'use strict';

// 依存パッケージを入れない（サプライチェーン対策）。Node 標準モジュールだけで書く。
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const { spawn, execFile } = require('child_process');
const store = require('./store');
const { msg, langOf, serverLang } = require('./messages');
const gitDiff = require('./git-diff');
const attachments = require('./attachments');

// node server.js [作業フォルダ] [-p|--port <番号>] [--lan [--allow-host <名前>]...]。
// ポートは引数、環境変数 PORT、8787 の順に採る。
function parseArgs(argv) {
  const args = { dir: null, port: null, lan: false, allowHosts: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-p' || a === '--port' || a === '--allow-host') {
      if (i + 1 >= argv.length) return { error: a };
      if (a === '--allow-host') args.allowHosts.push(argv[++i]);
      else args.port = argv[++i];
    } else if (a.startsWith('--port=')) {
      args.port = a.slice('--port='.length);
    } else if (a.startsWith('--allow-host=')) {
      args.allowHosts.push(a.slice('--allow-host='.length));
    } else if (a === '--lan') {
      args.lan = true;
    } else if (a.startsWith('-') || args.dir !== null) {
      return { error: a };
    } else {
      args.dir = a;
    }
  }
  return args;
}

function exitWith(key, params) {
  console.error(msg(serverLang(), key, params));
  process.exit(1);
}

const ARGS = parseArgs(process.argv.slice(2));
if (ARGS.error) exitWith('log.badArg', { arg: ARGS.error });
const PORT_TEXT = String(ARGS.port ?? process.env.PORT ?? 8787);
if (!/^\d{1,5}$/.test(PORT_TEXT) || Number(PORT_TEXT) < 1 || Number(PORT_TEXT) > 65535) {
  exitWith('log.badPort', { port: PORT_TEXT });
}
const PORT = Number(PORT_TEXT);
// permission-mcp.js からの問い合わせは、ポートではなくデータフォルダ（0700）内の Unix ソケットで受ける。
// 合言葉を claude の引数で渡すと同じマシンの他のユーザーに ps で見え、環境変数で渡すと claude が実行する
// コマンドにも渡るため、秘密を持たずにフォルダとソケットの権限で守る。ブラウザは Unix ソケットに接続できない。
const INTERNAL_SOCKET = store.internalSocketPath(PORT);
if (Buffer.byteLength(INTERNAL_SOCKET) > 107) exitWith('log.socketPathTooLong', { path: INTERNAL_SOCKET });
const LAN = ARGS.lan;
for (const name of ARGS.allowHosts) {
  if (!LAN) exitWith('log.allowHostNeedsLan');
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(name)) exitWith('log.badArg', { arg: name });
}
const ALLOWED_NAMES = new Set(['localhost', '127.0.0.1', ...ARGS.allowHosts.map((n) => n.toLowerCase())]);
const DEFAULT_DIR = path.resolve(ARGS.dir || process.cwd());
const TOKEN = crypto.randomBytes(24).toString('hex');
// 報告の HTML を iframe で見せるための、ファイル読み取り専用の合言葉。iframe の URL は報告内のスクリプトから
// 読めるため、送信や許可の操作ができる TOKEN とは分けておく。
const FILE_TOKEN = crypto.randomBytes(24).toString('hex');
const PUBLIC_DIR = path.join(__dirname, 'public');
// /send で断るコマンド。/clear 系は claude の会話 ID を変える。/help・/status は claude -p では使えない。
const CLEAR_COMMAND = /^\s*\/(clear|reset|new)(\s|$)/;
const UNAVAILABLE_COMMAND = /^\s*\/(help|status)(\s|$)/;
const IDLE_STOP_MS = Number(process.env.WEBUI_IDLE_STOP_SECONDS || 600) * 1000;
// 作業フォルダをファイルマネージャで開く機能。--lan のときは開くのがサーバ機の画面になり、
// 離れた端末からサーバ機でプログラムを起動できてしまうため、ボタンを隠すだけでなく API ごと切る。
const OPEN_FOLDER = !LAN && process.env.WEBUI_OPEN_FOLDER !== '0';

// 手元モードは loopback だけで待ち受ける。--lan（サーバモード）のときだけ全アドレスで待ち受け、
// 開発サーバに入れて LAN や Tailscale の端末から開けるようにする。
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';

// このマシンの IPv4 アドレス。Tailscale を後から起動してもアドレスが拾えるよう、毎回読む。
function localAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

// DNS リバインディング対策のため、Host の名前は決まったものに限る。ポートは問わない
// （SSH のポート転送では手元で選んだポートが Host に入るため）。サーバモードではこのマシンの
// アドレスと --allow-host の名前も通す。
function hostAllowed(host) {
  const m = /^([a-z0-9.-]+)(:\d{1,5})?$/i.exec(host || '');
  if (!m) return false;
  const name = m[1].toLowerCase();
  return ALLOWED_NAMES.has(name) || (LAN && localAddresses().includes(name));
}

// サーバモードで受け付ける接続元。loopback・プライベートアドレス・Tailscale（100.64.0.0/10）だけにし、
// グローバルなアドレスを持つネットワーク（公衆 Wi-Fi 等）にいても外からは使わせない。
function remoteAllowed(address) {
  const m = /^(?:::ffff:)?(\d+)\.(\d+)\.\d+\.\d+$/.exec(address || '');
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127);
}

const STATIC_FILES = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/chat': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/auth.js': ['auth.js', 'text/javascript; charset=utf-8'],
  '/limits.js': ['limits.js', 'text/javascript; charset=utf-8'],
  '/models.js': ['models.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/diff': ['diff.html', 'text/html; charset=utf-8'],
  '/diff.js': ['diff.js', 'text/javascript; charset=utf-8'],
  // タブの印。会話の画面は、許可・回答待ちと応答中で色の違う印に差し替える（app.js）。
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/favicon-busy.svg': ['favicon-busy.svg', 'image/svg+xml'],
  '/favicon-wait.svg': ['favicon-wait.svg', 'image/svg+xml'],
};

const { isDirectory } = store;

if (!isDirectory(DEFAULT_DIR)) exitWith('log.noDefaultDir', { dir: DEFAULT_DIR });

// 会話 ID は claude の session_id と同じ値。新しい会話は --session-id で ID を先に決めて起動し、
// 止めた会話は --resume で起こし直す（どちらも ID は変わらないことを実機で確認済み）。
const sessions = new Map();

// meta は一覧に出す情報（作業フォルダ・題名・時刻）。hasConversation は Claude Code の会話ファイルが
// できているか（最初のターンまでは作られず --resume できない）。
function registerSession(meta, history) {
  const session = {
    id: meta.id,
    cwd: meta.cwd,
    meta,
    proc: null,
    turnActive: false,
    stopping: false,
    // 動いているバックグラウンド作業（サブエージェント・コマンド）。claude が変わるたびに全件を送ってくる。
    // 再読み込みした画面に今の一覧を出すため、最新のものを持っておく。
    backgroundTasks: [],
    // ブラウザ再読み込み時に会話を復元できるよう、表示したイベントを保持して再送する。
    // 保存済みの会話は、最初に開かれたときに Claude Code の保存ファイルから組み立てる。
    history,
    clients: new Set(),
    // 回答待ちの許可問い合わせ。id → { resolve, input, toolUseId }。
    pendingPermissions: new Map(),
    // 動いている claude に付けたモデルと effort。選び直したものと違えば、次の発言で起こし直す。
    launchedWith: { model: meta.model || '', effort: meta.effort || '' },
    switchPending: false,
    lastActivity: Date.now(),
  };
  sessions.set(meta.id, session);
  return session;
}

// Claude Code での会話の名前（claude -n）。ターミナルの /resume の一覧や、別の会話から送るときの宛先に出る。
// 題名（最初の発言）は会話を作った後に決まり、名前は最初の起動で渡すため、題名とは別に打ちやすい英字3文字＋数字3文字を付ける。
// cc-webui の会話どうしでは重ねない。
function newSessionName() {
  const used = new Set([...sessions.values()].map((s) => s.meta.name));
  for (;;) {
    const letters = Array.from({ length: 3 }, () => String.fromCharCode(97 + crypto.randomInt(26))).join('');
    const name = `${letters}${String(crypto.randomInt(1000)).padStart(3, '0')}`;
    if (!used.has(name)) return name;
  }
}

function createNewSession(cwd, settings = {}) {
  const now = new Date().toISOString();
  const meta = { id: crypto.randomUUID(), cwd, title: '', name: newSessionName(), origin: 'webui', hasConversation: false, createdAt: now, updatedAt: now, ...settings };
  store.saveMeta(meta);
  return registerSession(meta, []);
}

// コンテキストの上限は会話記録に残らず、ターンの終わり（result）のモデル別集計にしか出ない。
// サブエージェントが別のモデルを使うと複数並ぶため、本体のモデル（init の model）の値を取る。
function contextWindowOf(modelUsage, model) {
  if (!modelUsage || typeof modelUsage !== 'object') return null;
  const entries = Object.values(modelUsage);
  const entry = modelUsage[model] || (entries.length === 1 ? entries[0] : null);
  return entry && Number.isFinite(entry.contextWindow) ? entry.contextWindow : null;
}

function touchMeta(session, changes) {
  Object.assign(session.meta, changes, { updatedAt: new Date().toISOString() });
  store.saveMeta(session.meta);
}

function ensureHistory(session) {
  if (session.history === null) session.history = store.rebuildHistory(session.meta);
  return session.history;
}

function broadcast(session, event) {
  ensureHistory(session).push(event);
  session.lastActivity = Date.now();
  store.appendUiEvent(session.id, event);
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of session.clients) res.write(data);
}

function statusOf(session) {
  // 待っているのが Claude からの質問だけなら「回答待ち」。許可の確認が1つでもあれば「許可待ち」。
  if (session.pendingPermissions.size > 0) {
    return [...session.pendingPermissions.values()].every((p) => p.toolName === 'AskUserQuestion') ? 'question' : 'permission';
  }
  if (session.turnActive) return 'responding';
  if (isRunning(session)) return 'idle';
  return 'stopped';
}

const summaryOf = (session) => ({
  id: session.id,
  cwd: session.cwd,
  title: session.meta.title,
  name: session.meta.name || '',
  origin: session.meta.origin,
  status: statusOf(session),
  createdAt: session.meta.createdAt,
  updatedAt: session.meta.updatedAt,
  trashed: Boolean(session.meta.trashedAt),
  tasks: session.backgroundTasks.length,
  transcriptMissing: Boolean(session.transcriptMissing),
});

// cc-webui の外で起きた変化（会話記録が消えた・ターミナルで続けて更新された）は届かないため、
// ダッシュボードを開いたときにディスクを見直す。状態が変わるたびには見ない（会話が多いと重いため）。
function refreshFromDisk() {
  let changed = false;
  for (const session of sessions.values()) {
    if (!session.meta.hasConversation) continue;
    const file = store.findTranscript(session.id, session.cwd);
    if (Boolean(session.transcriptMissing) !== !file) {
      session.transcriptMissing = !file;
      changed = true;
    }
    if (!file) continue;
    const modified = fs.statSync(file).mtime.toISOString();
    if (modified > session.meta.updatedAt) {
      session.meta.updatedAt = modified;
      store.saveMeta(session.meta);
      changed = true;
    }
  }
  return changed;
}

const listSessions = () => [...sessions.values()].map(summaryOf).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

// ダッシュボードには一覧を丸ごと送り直す。会話数は多くても数百件で、差分管理より単純さを取る。
const dashboardClients = new Set();
// claude は返事のたびに 5 時間枠と週の枠の使用量を知らせてくる。サーバを起動し直した直後は
// 届くまで値がないため、前回の値を「いつの値か」と一緒に出す（live: false）。
let rateLimits = store.loadRateLimits();
let rateLimitsLive = false;
const limitsMessage = () => `data: ${JSON.stringify({ type: 'limits', limits: rateLimits, live: rateLimitsLive })}\n\n`;

// 入力欄の下に出すブランチ名を送る。会話の途中で Claude が切り替えることがあるため、
// 会話の画面を開いたときと返答が終わるたびに取り直す。記録には残さない。
async function sendBranch(session, targets) {
  let branch = '';
  try {
    branch = await gitDiff.currentBranch(session.cwd);
  } catch (e) {
    // git が無い・作業フォルダが消えたなどのときは出さない。
  }
  const data = `data: ${JSON.stringify({ type: 'webui_branch', branch })}\n\n`;
  for (const res of targets()) if (!res.destroyed) res.write(data);
}

function updateRateLimits(info) {
  const pick = (w) => (w && typeof w.utilization === 'number' ? { utilization: w.utilization, resetsAt: w.resetsAt, status: w.status } : null);
  const windows = (info && info.unifiedWindows) || {};
  rateLimits = { fiveHour: pick(windows.five_hour), sevenDay: pick(windows.seven_day), receivedAt: Date.now() };
  rateLimitsLive = true;
  try {
    store.saveRateLimits(rateLimits);
  } catch (e) {
    // 保存できなくても、起動している間は表示できる。
  }
  for (const res of dashboardClients) res.write(limitsMessage());
  // 会話の画面には会話の通知の口で送る。一覧の口も開くと、ブラウザの同時接続の上限（6本）に早く届くため。
  for (const s of sessions.values()) for (const res of s.clients) res.write(limitsMessage());
}

function notifyDashboard() {
  const data = `data: ${JSON.stringify({ type: 'sessions', sessions: listSessions() })}\n\n`;
  for (const res of dashboardClients) res.write(data);
}

const isRunning = (session) => session.proc !== null && session.proc.exitCode === null && session.proc.signalCode === null;

// ターミナルの auto モードと同じく、確認が要る操作だけ permission-mcp.js 経由でブラウザに聞く。
// --strict-mcp-config は付けない。作業フォルダやユーザー設定の MCP サーバもターミナルと同じく使えるようにするため。
// 補完の候補。この画面で断るコマンド（/clear・/help など）は出さない。
function commandsOf(response) {
  const list = response && Array.isArray(response.commands) ? response.commands : [];
  return list
    .filter((c) => c && typeof c.name === 'string' && c.name !== '')
    .filter((c) => !CLEAR_COMMAND.test(`/${c.name}`) && !UNAVAILABLE_COMMAND.test(`/${c.name}`))
    .map((c) => ({
      name: c.name,
      // メニュー用の短い説明があればそちらを使う。
      description: String((typeof c.menuDescription === 'string' && c.menuDescription) || c.description || '').slice(0, 300),
      argumentHint: typeof c.argumentHint === 'string' ? c.argumentHint.slice(0, 100) : '',
    }));
}

// 選べるモデルと effort。claude の初期化要求の応答に入っている一覧を使い、cc-webui には書かない
// （claude の版が上がって増えても直さずに済むように）。'default' は「設定ファイルの既定」と紛らわしいため外し、
// モデルを選ばないとき（--model を付けない）の effort の候補にだけ使う。
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
let modelChoices = { models: [], defaultEfforts: [] };
// 一覧は作業フォルダの設定（availableModels）で変わるため、会話の画面とその確かめには、同じフォルダの claude が
// 返した一覧を使う。共通の一覧（ホームで問い合わせたもの）は、ダッシュボードと、まだ一覧が届いていないフォルダに使う。
// サーバのメモリにだけ持つ（再起動後は、そのフォルダの会話を起こすまで共通の一覧になる）。
const folderModelChoices = new Map();
const choicesFor = (session) => folderModelChoices.get(session.cwd) || modelChoices;
const effortsOf = (m) => (m.supportsEffort && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((l) => EFFORT_LEVELS.includes(l)) : []);

// cwd を渡すとそのフォルダの一覧、渡さないと共通の一覧を置き換え、それを使う画面にだけ送る。
function updateModelChoices(response, cwd) {
  const list = response && Array.isArray(response.models) ? response.models.filter((m) => m && typeof m.value === 'string' && m.value !== '') : [];
  if (list.length === 0) return;
  const fallback = list.find((m) => m.value === 'default');
  const choices = {
    models: list
      .filter((m) => m.value !== 'default' && !m.value.startsWith('-'))
      .map((m) => ({
        value: m.value,
        name: String(m.displayName || m.value).slice(0, 100),
        description: String(m.description || '').slice(0, 200),
        // 古い版など、ターミナルの /model でも奥にしまわれているもの。
        more: Boolean(m.overflow),
        // 会話記録に残るモデル名（claude-opus-5-5 など）。既定で動いたときの表示名を引くのに使う。
        resolved: typeof m.resolvedModel === 'string' ? m.resolvedModel : m.value,
        efforts: effortsOf(m),
      })),
    defaultEfforts: fallback ? effortsOf(fallback) : EFFORT_LEVELS,
  };
  if (cwd) folderModelChoices.set(cwd, choices);
  else modelChoices = choices;
  if (!cwd) for (const res of dashboardClients) res.write(modelsMessage(choices));
  for (const session of sessions.values()) {
    if (cwd ? session.cwd !== cwd : folderModelChoices.has(session.cwd)) continue;
    for (const res of session.clients) res.write(modelsMessage(choices));
  }
}

const modelsMessage = (choices) => `data: ${JSON.stringify({ type: 'models', ...choices })}\n\n`;

// 画面から届いたモデルと effort を、一覧にあるものだけ通す。空は「既定」（付けない）。
// 引数として claude に渡すため、一覧が取れていないときは既定しか受けない。
function modelSettingsOf(body, choices) {
  const model = typeof body.model === 'string' ? body.model : '';
  const effort = typeof body.effort === 'string' ? body.effort : '';
  const choice = choices.models.find((m) => m.value === model);
  if (model !== '' && !choice) return null;
  if (effort !== '' && !(choice ? choice.efforts : choices.defaultEfforts).includes(effort)) return null;
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

// ダッシュボードで新しい会話を始めるときは claude がまだ動いていないため、サーバの起動時に一覧だけ取りに行く。
// MCP サーバは起こさず、会話も保存しない。会話を起こすたびの応答では、そのフォルダの一覧を取り直す。
function loadModelChoices() {
  const requestId = `webui-models-${crypto.randomUUID()}`;
  const proc = spawn(
    'claude',
    ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence'],
    { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'] },
  );
  proc.on('error', () => {});
  proc.stdin.on('error', () => {});
  const timer = setTimeout(() => proc.kill(), 30000);
  proc.once('exit', () => clearTimeout(timer));
  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    try {
      const event = JSON.parse(line);
      if (event.type === 'control_response' && event.response && event.response.request_id === requestId) {
        updateModelChoices(event.response.response);
        proc.stdin.end();
        proc.kill();
      }
    } catch (e) {
      // 一覧が取れなければ、選択欄が「既定」だけになる
    }
  });
  proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } }) + '\n');
}

// 分岐した会話は、最初の起動で元の会話を分岐点まで写して新しい ID で始める（以後は普通に --resume）。
// --resume-session-at は --help に載っていない。分岐点の返答（記録の uuid）までで会話を切る。
function resumeArgs(meta) {
  if (meta.hasConversation) return ['--resume', meta.id];
  if (meta.forkFrom) return ['--session-id', meta.id, '--resume', meta.forkFrom.id, '--fork-session', '--resume-session-at', meta.forkFrom.at];
  return ['--session-id', meta.id];
}

function startProcess(session) {
  const proc = spawn(
    'claude',
    [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      ...resumeArgs(session.meta),
      // 選ばなかったものは付けず、ターミナルと同じく設定ファイルの既定で動かす。
      ...(session.meta.model ? ['--model', session.meta.model] : []),
      ...(session.meta.effort ? ['--effort', session.meta.effort] : []),
      // 名前は会話記録ができる前（最初の起動）にだけ渡す。記録に残り、--resume では付けなくても引き継がれる（実機で確認）。
      // 毎回渡すと、ターミナルで付け直した名前を戻してしまう。
      ...(!session.meta.hasConversation && session.meta.name ? ['-n', session.meta.name] : []),
      '--permission-mode', 'auto',
      '--mcp-config', JSON.stringify({
        mcpServers: {
          webui: {
            command: process.execPath,
            args: [path.join(__dirname, 'permission-mcp.js')],
            env: {
              WEBUI_SOCKET: INTERNAL_SOCKET,
              WEBUI_SESSION_ID: session.id,
            },
          },
        },
      }),
      '--permission-prompt-tool', 'mcp__webui__approve',
    ],
    { cwd: session.cwd, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  session.proc = proc;
  session.launchedWith = { model: session.meta.model || '', effort: session.meta.effort || '' };
  // 終わりかけの claude に書くと EPIPE などが出て、聞き手がいなければ node ごと落ちる。
  // 終了は 'exit' で画面に出すので、書き込みの失敗はここで捨てる。
  proc.stdin.on('error', () => {});
  // 入力欄の補完に使うコマンドの一覧を、発言を待たずに問い合わせる。Agent SDK と同じ stream-json の
  // 初期化要求で、API は呼ばない（[停止] の中断要求と同じく、ドキュメントにはない）。init の slash_commands は
  // 1 通目を送るまで届かず説明文もないため使わない。返事が来なければ補完が出ないだけで、会話には影響しない。
  session.initRequestId = `webui-init-${crypto.randomUUID()}`;
  proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: session.initRequestId, request: { subtype: 'initialize' } }) + '\n');
  // 届いたメッセージは会話記録から読む。今ある分は読み直し（rebuildHistory）で出ているので、末尾から読む。
  const transcript = store.findTranscript(session.id, session.cwd);
  session.transcriptOffset = transcript ? fs.statSync(transcript).size : 0;
  session.stopping = false;
  session.turnActive = false;
  notifyDashboard();

  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    try {
      const event = JSON.parse(line);
      if (event.type === 'control_response' && event.response && event.response.request_id === session.initRequestId) {
        session.commands = commandsOf(event.response.response);
        updateModelChoices(event.response.response, session.cwd);
        // 記録には残さない（開き直したときは webui_hello で渡す）。開いているタブにだけ送る。
        const data = `data: ${JSON.stringify({ type: 'webui_commands', commands: session.commands })}\n\n`;
        for (const res of session.clients) res.write(data);
        return;
      }
      // ターンは init で始まり result で終わる。バックグラウンド作業の完了通知でも
      // 発言なしにターンが始まるため、送信の有無ではなく出力で判定する。
      // 別のセッションから届いたメッセージは、返事より先に出す。claude が会話記録に書くのは
      // 番が始まった（init）後のことがあるため、init だけでなく出力のたびに読む。
      if (event.type === 'assistant' || event.type === 'user' || event.type === 'result' || (event.type === 'system' && event.subtype === 'init')) {
        broadcastPeerMessages(session);
      }
      if (event.type === 'system' && event.subtype === 'init') {
        session.turnActive = true;
        session.model = event.model;
        if (!session.meta.hasConversation) touchMeta(session, { hasConversation: true });
      }
      if (event.type === 'result') {
        session.turnActive = false;
        // 再読み込みやサーバの再起動の後も割合を出せるよう、上限は会話の情報に残す。
        const contextWindow = contextWindowOf(event.modelUsage, session.model);
        if (contextWindow) event.webui_context_window = contextWindow;
        // 「既定」が実際に何だったかを、直前の応答で使われた値から覚えておく。画面で「既定」の代わりに出す。
        // effort の既定はモデルごとに違うため、そのとき付けていたモデルの設定ごとに持つ。
        // API を呼ばないターン（/context など、num_turns 0）は返事を記録に残さず、最後の返事が前の起動のものになるため読まない。
        const transcript = event.num_turns !== 0 ? store.findTranscript(session.id, session.cwd) : null;
        const used = transcript ? store.lastUsedModel(transcript) : null;
        const seen = session.meta.seenDefaults || { model: '', efforts: {} };
        if (used && session.launchedWith.model === '') seen.model = used.model;
        if (used && used.effort && session.launchedWith.effort === '') seen.efforts[session.launchedWith.model] = used.effort;
        touchMeta(session, { ...(contextWindow ? { contextWindow } : {}), ...(used ? { seenDefaults: seen } : {}) });
        if (used) {
          const data = `data: ${JSON.stringify({ type: 'webui_seen_defaults', seenDefaults: seen })}\n\n`;
          for (const res of session.clients) res.write(data);
        }
        sendBranch(session, () => session.clients);
      }
      if (event.type === 'rate_limit_event') updateRateLimits(event.rate_limit_info);
      // 入力欄の /rename で名前が変わった。画面に出す名前を合わせる。
      if (event.type === 'system' && event.subtype === 'session_title_changed' && typeof event.title === 'string' && event.title !== ''
        && event.title !== session.meta.name) {
        touchMeta(session, { name: event.title });
        notifyDashboard();
      }
      if (event.type === 'system' && event.subtype === 'background_tasks_changed') {
        session.backgroundTasks = Array.isArray(event.tasks) ? event.tasks : [];
        // 一覧の [ゴミ箱] を、作業が終わったら押せるようにする。
        notifyDashboard();
      }
      broadcast(session, event);
      if (event.type === 'result' || (event.type === 'system' && event.subtype === 'init')) notifyDashboard();
    } catch (e) {
      broadcast(session, { type: 'webui_raw', text: line });
    }
  });
  readline.createInterface({ input: proc.stderr }).on('line', (line) => {
    broadcast(session, { type: 'webui_stderr', text: line });
  });
  proc.on('exit', (code, signal) => {
    session.turnActive = false;
    session.backgroundTasks = [];
    cancelPendingPermissions(session, msg(claudeLang(session), 'claude.processEnded'));
    broadcast(session, { type: 'webui_exit', code, signal, intentional: session.stopping !== false, reason: session.stopping || undefined });
    notifyDashboard();
  });
  proc.on('error', (err) => {
    broadcast(session, { type: 'webui_exit', code: null, signal: null, error: err.message });
  });
}

// reason は画面に出す停止理由（'idle' = 使われていない、'shutdown' = サーバ停止、'trash' = ゴミ箱に移した、'manual' = ダッシュボードの停止ボタン）。
function stopProcess(session, reason) {
  if (!isRunning(session)) return Promise.resolve();
  session.stopping = reason;
  // 待っている間に発言で起こし直されると session.proc が差し替わるため、止める対象を固定する。
  const proc = session.proc;
  return new Promise((resolve) => {
    proc.once('exit', resolve);
    proc.stdin.end();
    proc.kill('SIGTERM');
    setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }, 5000).unref();
  });
}

function broadcastPeerMessages(session) {
  const file = store.findTranscript(session.id, session.cwd);
  if (!file) return;
  const { events, offset } = store.readPeerMessagesSince(file, session.transcriptOffset || 0);
  session.transcriptOffset = offset;
  // 本文は会話記録にあるので、画面用の記録（ui-events）には書かない。書くと読み直しで二重に出る。
  const history = ensureHistory(session);
  for (const ev of events) {
    if (history.some((h) => h.type === 'webui_peer' && h.uuid === ev.uuid)) continue;
    history.push(ev);
    const data = `data: ${JSON.stringify(ev)}\n\n`;
    for (const res of session.clients) res.write(data);
  }
}

// extra は画面に残す回答の中身（質問への答えなど）。読み直したときもカードに出せるよう記録に残す。
function answerPermission(session, id, decision, label, extra = {}) {
  const pending = session.pendingPermissions.get(id);
  if (!pending) return false;
  session.pendingPermissions.delete(id);
  pending.resolve(decision);
  broadcast(session, {
    type: 'webui_permission_answered',
    id,
    tool_use_id: pending.toolUseId,
    decision: label || (decision ? decision.behavior : 'cancelled'),
    ...extra,
  });
  notifyDashboard();
  return true;
}

// 画面から来た答えのうち、実際に聞かれた質問への文字列の答えだけを通す。全問に答えていなければ null。
function questionAnswers(input, given) {
  const questions = Array.isArray(input.questions) ? input.questions : [];
  if (!given || typeof given !== 'object' || questions.length === 0) return null;
  const answers = {};
  for (const q of questions) {
    const a = given[q.question];
    if (typeof a !== 'string' || a.trim() === '') return null;
    answers[q.question] = a.trim().slice(0, 4000);
  }
  return answers;
}

// Claude に渡す文（許可の拒否の理由）は、その会話を開いているブラウザの言語にする。
const claudeLang = (session) => session.lang || serverLang();

function cancelPendingPermissions(session, message) {
  for (const id of [...session.pendingPermissions.keys()]) {
    answerPermission(session, id, { behavior: 'deny', message }, 'cancelled');
  }
}

// 開いているタブがなく応答もしていない会話は、claude を止めてメモリを空ける。次の発言で --resume する。
setInterval(() => {
  const now = Date.now();
  for (const session of sessions.values()) {
    // バックグラウンド作業は動いている間ストリームに何も出さないことがあり、止めると作業ごと終わるため待つ。
    if (isRunning(session) && !session.turnActive && session.pendingPermissions.size === 0
      && session.backgroundTasks.length === 0
      && session.clients.size === 0 && now - session.lastActivity > IDLE_STOP_MS) {
      stopProcess(session, 'idle');
    }
  }
}, Math.min(60 * 1000, IDLE_STOP_MS)).unref();

function tokenMatches(given, expected = TOKEN) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// WSL では Linux のパスを Windows 形式に直してエクスプローラに渡す。起動できたかだけを見て、
// 終了コードは見ない（explorer.exe はフォルダを開けても 1 を返す）。
function launchDetached(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// file を渡すと、そのファイルを選んだ状態でフォルダを開く。xdg-open には選ぶ指定がないため、
// Linux では入っているフォルダを開くだけにする。explorer.exe の /select, とパスを 1 つの引数にすると、
// パスに空白があるとき全体が引用符で囲まれ、エクスプローラが解釈できずに既定のフォルダを開く。
// macOS の open は、フォルダでも Foo.app のようなアプリの束だと起動してしまう。返答中のパスから来た
// フォルダ（inner）は、中を開かずに -R で親フォルダの中に選んだ状態で出す。
async function openFolder(dir, file, inner = false) {
  if (process.platform === 'darwin') return launchDetached('open', file || inner ? ['-R', file || dir] : [dir]);
  if (process.platform === 'win32') return launchDetached('explorer.exe', file ? ['/select,', file] : [dir]);
  if (/microsoft/i.test(os.release())) {
    const winPath = await new Promise((resolve, reject) => {
      execFile('wslpath', ['-w', file || dir], (err, out) => (err ? reject(err) : resolve(out.trim())));
    });
    return launchDetached('explorer.exe', file ? ['/select,', winPath] : [winPath]);
  }
  return launchDetached('xdg-open', [file ? path.dirname(file) : dir]);
}

// 作業フォルダからの相対パスを実体のパスにする。シンボリックリンクで外を指すものも弾くため、
// 実体のパスで作業フォルダの内側か確かめる。内側になければ null。
function pathInside(cwd, relative) {
  try {
    const root = fs.realpathSync(cwd);
    const real = fs.realpathSync(path.resolve(root, relative));
    return real.startsWith(root + path.sep) ? { real, stat: fs.statSync(real) } : null;
  } catch (e) {
    return null;
  }
}

function fileInside(cwd, relative) {
  const found = pathInside(cwd, relative);
  return found && found.stat.isFile() ? found.real : null;
}

// フォルダを開くで渡せるもの（作業フォルダの内側にあるファイルかフォルダ）。渡せなければ null。
function openTarget(cwd, relative) {
  const found = pathInside(cwd, relative);
  if (!found) return null;
  if (found.stat.isFile()) return { dir: path.dirname(found.real), file: found.real };
  if (found.stat.isDirectory()) return { dir: found.real, file: null, inner: true };
  return null;
}

function deny(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        // 呼び出し側は body.xxx を読むため、null や配列は受け付けない。
        if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
        resolve(body);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// ブラウザからの操作系リクエストの共通検査。他サイトのページからの送信（CSRF）を Origin と合言葉で弾く。
// Host のポートは問わないため、Origin は Host との一致で見る。手元の別ポートで動く開発サーバの画面からの送信は、
// Origin のポートが違うので弾かれる。
function checkBrowserPost(req, res) {
  if (req.headers.origin !== `http://${req.headers.host}`) {
    deny(res, 403, 'bad origin');
    return false;
  }
  if (!tokenMatches(req.headers['x-webui-token'])) {
    deny(res, 403, 'bad token');
    return false;
  }
  return true;
}

// ストリームの 'error' は聞き手がいないと node ごと落とす（権限のないファイル、確認の後に消えたファイルなど）。
// 開けてから 200 を返すので、開けなければ 404 にできる。
function sendFile(res, file, headers) {
  const stream = fs.createReadStream(file);
  stream.on('open', () => {
    res.writeHead(200, headers);
    stream.pipe(res);
  });
  stream.on('error', () => {
    if (res.headersSent) res.destroy();
    else deny(res, 404, 'not found');
  });
}

function findSession(url, res) {
  const session = sessions.get(url.searchParams.get('s') || '');
  if (!session) deny(res, 404, 'no such session');
  return session;
}

async function serveStatic(req, res, url) {
  const [file, type] = STATIC_FILES[url.pathname];
  return sendFile(res, path.join(PUBLIC_DIR, file), {
    'Content-Type': type,
    // claude の出力に HTML が混ざっても実行されないよう、外部読み込みとインラインスクリプトを禁止する。
    // blob: は送る前の添付のサムネイル用。blob の URL はこの画面のスクリプトしか作れない。
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
}

async function handleDashboardEvents(req, res, url) {
  if (!tokenMatches(url.searchParams.get('t'))) return deny(res, 403, 'bad token');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  res.write(`data: ${JSON.stringify({ type: 'config', defaultDir: DEFAULT_DIR, openFolder: OPEN_FOLDER })}\n\n`);
  res.write(modelsMessage(modelChoices));
  // 見直して変わったものは、ほかに開いているダッシュボードにも送る。
  if (refreshFromDisk()) notifyDashboard();
  res.write(`data: ${JSON.stringify({ type: 'sessions', sessions: listSessions() })}\n\n`);
  if (rateLimits) res.write(limitsMessage());
  dashboardClients.add(res);
  req.on('close', () => dashboardClients.delete(res));
  return;
}

async function handleCreateSession(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const cwd = typeof body.cwd === 'string' && body.cwd.trim() !== '' ? path.resolve(body.cwd.trim()) : DEFAULT_DIR;
  if (!path.isAbsolute(body.cwd ? body.cwd.trim() : DEFAULT_DIR)) return deny(res, 400, msg(langOf(req), 'err.cwdNotAbsolute'));
  if (!isDirectory(cwd)) return deny(res, 400, msg(langOf(req), 'err.noFolder', { dir: cwd }));
  const settings = modelSettingsOf(body, modelChoices);
  if (!settings) return deny(res, 400, 'bad model or effort');
  // 名前は空なら自動で付ける。別の会話から名前を宛先にして送るときに迷わないよう、cc-webui の会話どうしでは重ねない。
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name !== '') {
    if (name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) return deny(res, 400, msg(langOf(req), 'err.badName'));
    if ([...sessions.values()].some((s) => s.meta.name === name)) return deny(res, 409, msg(langOf(req), 'err.nameTaken', { name }));
  }
  const session = createNewSession(cwd, { ...settings, ...(name !== '' ? { name } : {}) });
  startProcess(session);
  notifyDashboard();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ id: session.id }));
}

// 会話を、Claude の返答（記録の uuid）までで分岐する。claude は最初の発言で起動する（送る前に記録は写らない）。
async function handleFork(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  const source = findSession(url, res);
  if (!source) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const at = typeof body.at === 'string' ? body.at : '';
  const file = store.isValidSessionId(at) && source.meta.hasConversation ? store.findTranscript(source.id, source.cwd) : null;
  const record = file ? store.findAssistantRecord(file, at) : null;
  if (!record) return deny(res, 400, 'bad fork point');
  const { model, effort, seenDefaults, contextWindow } = source.meta;
  const session = createNewSession(source.cwd, {
    title: source.meta.title ? msg(langOf(req), 'title.forked', { title: source.meta.title }) : '',
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(seenDefaults ? { seenDefaults } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    forkFrom: { id: source.id, at },
  });
  store.copyUiEventsUntil(source.id, session.id, record.timestamp || '');
  // 写した記録から組み立て直す
  session.history = null;
  notifyDashboard();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ id: session.id }));
}

// 会話のモデルと effort を選び直す。動いている claude には effort を変える手段がないため、
// ここでは保存だけして、次の発言で起こし直す（モデルだけ先に変える set_model は使わず、どちらも同じ流れにする）。
// 起こし直すと応答・許可の問い合わせ・バックグラウンドの作業が止まるため、そのどれかがある間は断る。
async function handleModelSettings(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  const session = findSession(url, res);
  if (!session) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const settings = modelSettingsOf(body, choicesFor(session));
  if (!settings) return deny(res, 400, 'bad model or effort');
  if (session.turnActive || session.pendingPermissions.size > 0 || session.backgroundTasks.length > 0) {
    return deny(res, 409, msg(langOf(req), 'err.modelBusy'));
  }
  // 一覧の並び（最終更新）は動かさない。
  delete session.meta.model;
  delete session.meta.effort;
  Object.assign(session.meta, settings);
  store.saveMeta(session.meta);
  const next = { model: settings.model || '', effort: settings.effort || '' };
  session.switchPending = next.model !== session.launchedWith.model || next.effort !== session.launchedWith.effort;
  const data = `data: ${JSON.stringify({ type: 'webui_model_settings', ...next })}\n\n`;
  for (const client of session.clients) client.write(data);
  res.writeHead(204);
  return res.end();
}

// 開けるのは登録済みの会話の作業フォルダと、その中のファイル（選んだ状態で開く）だけ。
// ファイルは作業フォルダからの相対パスで受け、外を指すものは断る。
async function handleOpenFolder(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  if (!OPEN_FOLDER) return deny(res, 403, 'open folder disabled');
  const session = findSession(url, res);
  if (!session) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  if (!isDirectory(session.cwd)) return deny(res, 400, msg(langOf(req), 'err.noFolder', { dir: session.cwd }));
  // ファイルはそれを選んだ状態で、フォルダはそのフォルダを開く。
  let target = { dir: session.cwd, file: null };
  if (typeof body.path === 'string') {
    target = openTarget(session.cwd, body.path);
    if (!target) return deny(res, 404, 'not found');
  }
  try {
    await openFolder(target.dir, target.file, target.inner);
  } catch (e) {
    return deny(res, 500, e.message);
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end('{}');
}

// 返答中のパスのうち、押して開けるものだけを返す。開けないパスを押せる見た目にしないため、画面が描く前に聞く。
const OPENABLE_MAX = 200;
async function handleOpenablePaths(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  if (!OPEN_FOLDER) return deny(res, 403, 'open folder disabled');
  const session = findSession(url, res);
  if (!session) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  if (!Array.isArray(body.paths)) return deny(res, 400, 'bad body');
  const openable = body.paths.slice(0, OPENABLE_MAX)
    .filter((p) => typeof p === 'string' && openTarget(session.cwd, p));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ paths: openable }));
}

// 待機中の claude をダッシュボードから止めてメモリを空ける。会話は残り、次の発言で --resume する。
// 応答中・許可待ち・バックグラウンド作業中は、止めると作業ごと終わるためゴミ箱と同じく断る。
async function handleStop(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const session = sessions.get(typeof body.id === 'string' ? body.id : '');
  if (!session) return deny(res, 404, 'no such session');
  if (['responding', 'permission', 'question'].includes(statusOf(session))) return deny(res, 409, msg(langOf(req), 'err.busyCannotStop'));
  if (session.backgroundTasks.length > 0) return deny(res, 409, msg(langOf(req), 'err.backgroundCannotStop'));
  await stopProcess(session, 'manual');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end('{}');
}

// ゴミ箱。移す・戻すは meta の trashedAt だけを変え、一覧の並び（最終更新）は動かさない。
// 応答中・許可待ちの会話は作業の途中で止まらないよう移させない。移すときは待機中の claude を止める。
// 完全に削除するのはゴミ箱にある会話だけで、消すのはこの画面の記録だけ（Claude Code の会話記録は残す）。
const TRASH_ACTIONS = { '/api/sessions/trash': 'trash', '/api/sessions/restore': 'restore', '/api/sessions/delete': 'delete' };
async function handleTrashAction(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const session = sessions.get(typeof body.id === 'string' ? body.id : '');
  if (!session) return deny(res, 404, 'no such session');
  const action = TRASH_ACTIONS[url.pathname];
  if (action === 'trash') {
    if (['responding', 'permission', 'question'].includes(statusOf(session))) return deny(res, 409, msg(langOf(req), 'err.busyCannotTrash'));
    // 返事が終わってもバックグラウンドの作業は動いていることがあり、claude を止めると作業ごと終わる。
    if (session.backgroundTasks.length > 0) return deny(res, 409, msg(langOf(req), 'err.backgroundCannotTrash'));
    session.meta.trashedAt = new Date().toISOString();
    store.saveMeta(session.meta);
    await stopProcess(session, 'trash');
  } else if (action === 'restore') {
    delete session.meta.trashedAt;
    store.saveMeta(session.meta);
  } else {
    if (!session.meta.trashedAt) return deny(res, 409, 'not in trash');
    // 止まるのを待つ前に一覧から外す。同じ claude の終わりを待っている発言（/send）が先に動き出しても、
    // 会話がないと分かって起こし直さない（後で外すと、起こし直した claude が消した記録をまた書く）。
    sessions.delete(session.id);
    await stopProcess(session, 'trash');
    for (const client of session.clients) client.end();
    store.deleteSessionRecords(session.id);
  }
  notifyDashboard();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end('{}');
}

// ターミナルで始めた会話を ID で一覧に加える。元の作業フォルダで再開しないと、Claude が別の場所の
// ファイルを操作してしまうため、フォルダを割り出し、決まらなければ利用者に選んでもらう。
async function handleAddSession(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const id = typeof body.id === 'string' ? body.id.trim().toLowerCase() : '';
  if (!store.isValidSessionId(id)) return deny(res, 400, msg(langOf(req), 'err.badSessionId'));
  const json = (obj) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  if (sessions.has(id)) return json({ id });

  const detected = store.detectFolderCandidates(id);
  if (!detected.found) return deny(res, 404, msg(langOf(req), 'err.sessionNotFound'));
  let cwd = typeof body.cwd === 'string' && body.cwd.trim() !== '' ? body.cwd.trim() : null;
  if (cwd === null) {
    if (detected.candidates.length !== 1) return json({ needsFolder: true, candidates: detected.candidates });
    cwd = detected.candidates[0];
  }
  if (!path.isAbsolute(cwd)) return deny(res, 400, msg(langOf(req), 'err.cwdNotAbsolute'));
  if (!isDirectory(cwd)) return deny(res, 400, msg(langOf(req), 'err.noFolder', { dir: cwd }));

  const now = new Date().toISOString();
  const meta = { id, cwd: path.resolve(cwd), title: detected.title, ...(detected.name ? { name: detected.name } : {}), origin: 'added', hasConversation: true, createdAt: now, updatedAt: now };
  store.saveMeta(meta);
  registerSession(meta, null);
  notifyDashboard();
  return json({ id });
}

// EventSource はヘッダを付けられないため /events だけクエリで合言葉を受け取る。
async function handleEvents(req, res, url) {
  if (!tokenMatches(url.searchParams.get('t'))) return deny(res, 403, 'bad token');
  const session = findSession(url, res);
  if (!session) return;
  session.lang = langOf(req);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  res.write(`data: ${JSON.stringify({ type: 'webui_hello', id: session.id, cwd: session.cwd, title: session.meta.title, name: session.meta.name || '', running: isRunning(session), fileToken: FILE_TOKEN, contextWindow: session.meta.contextWindow || null, openFolder: OPEN_FOLDER, commands: session.commands || [], ...choicesFor(session), model: session.meta.model || '', effort: session.meta.effort || '', seenDefaults: session.meta.seenDefaults || null, canFork: Boolean(session.meta.hasConversation) })}\n\n`);
  for (const event of ensureHistory(session)) res.write(`data: ${JSON.stringify(event)}\n\n`);
  // ターミナルの会話などはターンの終わり（result）が記録に残らず、再送だけでは応答中のまま見えるため、今の状態を送る。
  res.write(`data: ${JSON.stringify({ type: 'webui_state', responding: session.turnActive, running: isRunning(session), tasks: session.backgroundTasks })}\n\n`);
  if (rateLimits) res.write(limitsMessage());
  sendBranch(session, () => [res]);
  session.clients.add(res);
  session.lastActivity = Date.now();
  req.on('close', () => {
    session.clients.delete(res);
    session.lastActivity = Date.now();
  });
  return;
}

// 差分の読み取り。カスタムヘッダの合言葉が要るため、他サイトのページからは（CORS の事前確認で）呼べない。
const DIFF_PATHS = ['/api/diff', '/api/diff/summary', '/api/diff/commits', '/api/diff/commit'];
async function handleDiff(req, res, url) {
  if (!tokenMatches(req.headers['x-webui-token'])) return deny(res, 403, 'bad token');
  const session = findSession(url, res);
  if (!session) return;
  const base = url.searchParams.get('base') || '';
  try {
    const untracked = url.searchParams.get('untracked') === '1';
    let body;
    if (url.pathname === '/api/diff/summary') body = await gitDiff.summary(session.cwd, base);
    else if (url.pathname === '/api/diff/commits') body = await gitDiff.commits(session.cwd, base);
    else if (url.pathname === '/api/diff/commit') body = await gitDiff.commitDiff(session.cwd, url.searchParams.get('id') || '', untracked);
    else body = await gitDiff.diff(session.cwd, base, untracked);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(body));
  } catch (e) {
    return deny(res, e.code === 'BAD_BASE' ? 400 : e.code === 'TOO_LARGE' ? 413 : 500, e.msgKey ? msg(langOf(req), e.msgKey, e.msgVars) : e.message);
  }
}

async function handleSend(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  const session = findSession(url, res);
  if (!session) return;
  session.lang = langOf(req);

  let body;
  let files;
  try {
    // 添付は base64 で届く。画面側で合計 30MB までに抑えている。
    body = await readJsonBody(req, 48 * 1024 * 1024);
    files = attachments.parse(body.attachments);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const text = typeof body.text === 'string' ? body.text : '';
  if (text.trim() === '' && files.length === 0) return deny(res, 400, 'empty');
  // /clear（別名 /reset・/new）は claude 側の会話 ID を変える。この画面は ID が変わらない前提で記録を読むため、
  // 送ると以後のやり取りが読み直しで消え、再開すると /clear 前の会話に戻る。新しい会話を作ってもらう。
  if (CLEAR_COMMAND.test(text)) return deny(res, 400, msg(langOf(req), 'err.clearNotSupported'));
  const unavailable = UNAVAILABLE_COMMAND.exec(text);
  if (unavailable) return deny(res, 400, msg(langOf(req), 'err.commandNotAvailable', { command: `/${unavailable[1]}` }));
  // 止めている最中（ゴミ箱に移した・使われていない）の claude は入力を閉じていて書けないため、終わるのを待って起こし直す。
  if (isRunning(session) && session.stopping) await new Promise((resolve) => session.proc.once('exit', resolve));
  if (!sessions.has(session.id)) return deny(res, 404, 'no such session');
  let saved;
  try {
    saved = attachments.save(session.cwd, files);
  } catch (e) {
    return deny(res, 500, `could not save attachments: ${e.message}`);
  }

  // 止めた会話・異常終了した会話・保存から読み込んだ会話は、発言したときに起こす。
  // 切り替えは起こし直しで行うため、応答・許可の問い合わせ・バックグラウンドの作業がある間は止めない。
  // 切り替えを受け付けた時点では待機中でも、発言が届くまでに状態が変わっていることがあるため、ここでも見る。
  // その間の発言は今の claude に渡し、切り替えは次の発言に持ち越す。
  const busy = session.turnActive || session.pendingPermissions.size > 0 || session.backgroundTasks.length > 0;
  if (session.switchPending && !busy) {
    session.switchPending = false;
    if (isRunning(session)) await stopProcess(session, 'settings');
    if (!sessions.has(session.id)) return deny(res, 404, 'no such session');
    const model = session.meta.model || '';
    const choice = choicesFor(session).models.find((m) => m.value === model);
    broadcast(session, { type: 'webui_model_switched', model, name: choice ? choice.name : model, effort: session.meta.effort || '' });
  }
  if (!isRunning(session)) startProcess(session);
  if (!session.meta.title) {
    touchMeta(session, { title: (text.trim().split('\n')[0] || saved[0].name).slice(0, 80) });
    notifyDashboard();
  }
  const content = attachments.buildContent(text, saved, claudeLang(session));
  const message = { type: 'user', message: { role: 'user', content } };
  // claude の stdout には自分の発言が出てこないため、画面表示用に自分で流す。
  // 時刻は発言一覧に出す。会話記録から読み直したときと揃えるため、送った時刻を付ける。
  broadcast(session, { type: 'webui_user', text, attachments: saved.map((a) => ({ path: a.path, name: a.name, kind: a.kind })), ts: new Date().toISOString() });
  session.proc.stdin.write(JSON.stringify(message) + '\n');
  res.writeHead(204);
  return res.end();
}

async function handlePermission(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  const session = findSession(url, res);
  if (!session) return;
  session.lang = langOf(req);

  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const pending = session.pendingPermissions.get(body.id);
  if (!pending) return deny(res, 404, 'no such permission request');
  if (pending.toolName === 'AskUserQuestion') {
    // 質問への答えは、質問の入力に answers（質問の文 → 答え）を足して返すと Claude に届く（実機で確認済み）。
    if (body.allow !== true) {
      answerPermission(session, body.id, { behavior: 'deny', message: msg(claudeLang(session), 'claude.userSkippedQuestions') });
    } else {
      const answers = questionAnswers(pending.input, body.answers);
      if (!answers) return deny(res, 400, 'bad answers');
      answerPermission(session, body.id, { behavior: 'allow', updatedInput: { ...pending.input, answers } }, 'allow', { answers });
    }
    res.writeHead(204);
    return res.end();
  }
  // 計画の差し戻しは、直してほしい点を拒否の理由として渡す（ターミナルで「こう直して」と添えて戻すのと同じ）。
  const feedback = pending.toolName === 'ExitPlanMode' && typeof body.feedback === 'string' ? body.feedback.trim().slice(0, 20000) : '';
  if (body.allow !== true && feedback) {
    answerPermission(session, body.id, { behavior: 'deny', message: msg(claudeLang(session), 'claude.planRevise', { feedback }) }, 'deny', { feedback });
    res.writeHead(204);
    return res.end();
  }
  const decision = body.allow === true
    ? { behavior: 'allow', updatedInput: pending.input }
    : { behavior: 'deny', message: msg(claudeLang(session), 'claude.userDenied') };
  answerPermission(session, body.id, decision);
  res.writeHead(204);
  return res.end();
}

async function handleInterrupt(req, res, url) {
  if (!checkBrowserPost(req, res)) return;
  const session = findSession(url, res);
  if (!session) return;
  session.lang = langOf(req);
  if (!isRunning(session)) return deny(res, 409, 'claude is not running');
  if (!session.turnActive) return deny(res, 409, 'not responding');

  // SIGINT だと claude ごと終了するため、Agent SDK と同じ stream-json の中断要求を送る（実機で確認済み）。
  broadcast(session, { type: 'webui_interrupt_requested' });
  session.proc.stdin.write(JSON.stringify({
    type: 'control_request',
    request_id: `interrupt-${crypto.randomUUID()}`,
    request: { subtype: 'interrupt' },
  }) + '\n');
  // 中断で claude 側の問い合わせは無効になるが、permission-mcp.js の待ちは残るため、こちらで閉じる。
  cancelPendingPermissions(session, msg(claudeLang(session), 'claude.userInterrupted'));
  res.writeHead(204);
  return res.end();
}

// 作業フォルダ内のファイル配信（報告 HTML の埋め込み用）。報告内の相対パス（画像・CSS）が解決できるよう、
// クエリではなくパスで /files/<FILE_TOKEN>/<会話ID>/<作業フォルダからの相対パス> と受ける。
async function handleFile(req, res, url) {
  const [, , fileToken, sessionId, ...rest] = url.pathname.split('/');
  if (!tokenMatches(fileToken, FILE_TOKEN)) return deny(res, 403, 'bad token');
  const session = sessions.get(sessionId || '');
  if (!session) return deny(res, 404, 'no such session');
  let relative;
  try {
    relative = rest.map(decodeURIComponent).join('/');
  } catch (e) {
    return deny(res, 400, 'bad path');
  }
  const real = fileInside(session.cwd, relative);
  if (!real) return deny(res, 404, 'not found');
  return sendFile(res, real, {
    'Content-Type': contentTypeOf(real),
    // 新しいタブで直接開いた場合も、このアプリと別のオリジン扱いにして API や画面に触れさせない。
    // 報告が CDN のライブラリや外部画像を読めるよう、外部読み込みは止めない（利用者の判断）。
    'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
    'X-Content-Type-Options': 'nosniff',
    // 外部読み込み時に URL（ファイル用の合言葉を含む）を送らない。
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
}

async function handleRequest(req, res) {
  // DNS リバインディング対策。攻撃者ドメインを 127.0.0.1 に向けられても Host が一致しない。
  if (!hostAllowed(req.headers.host)) return deny(res, 403, 'bad host');
  if (LAN && !remoteAllowed(req.socket.remoteAddress)) return deny(res, 403, 'bad remote');

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && STATIC_FILES[url.pathname]) return serveStatic(req, res, url);

  if (req.method === 'GET' && url.pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  // 画面が合言葉の食い違い（サーバの再起動）を確かめる。EventSource からは 403 と通信断の区別がつかないため。
  if (req.method === 'GET' && url.pathname === '/auth-check') {
    res.writeHead(tokenMatches(req.headers['x-webui-token']) ? 204 : 403, { 'Cache-Control': 'no-store' });
    return res.end();
  }

  if (req.method === 'GET' && url.pathname === '/dashboard-events') return handleDashboardEvents(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/sessions') return handleCreateSession(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/sessions/fork') return handleFork(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/model-settings') return handleModelSettings(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/open-folder') return handleOpenFolder(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/openable-paths') return handleOpenablePaths(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/sessions/stop') return handleStop(req, res, url);
  if (req.method === 'POST' && TRASH_ACTIONS[url.pathname]) return handleTrashAction(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/sessions/add') return handleAddSession(req, res, url);
  if (req.method === 'GET' && url.pathname === '/events') return handleEvents(req, res, url);
  if (req.method === 'GET' && DIFF_PATHS.includes(url.pathname)) return handleDiff(req, res, url);
  if (req.method === 'POST' && url.pathname === '/send') return handleSend(req, res, url);
  if (req.method === 'POST' && url.pathname === '/permission') return handlePermission(req, res, url);
  if (req.method === 'POST' && url.pathname === '/interrupt') return handleInterrupt(req, res, url);
  if (req.method === 'GET' && url.pathname.startsWith('/files/')) return handleFile(req, res, url);

  deny(res, 404, 'not found');
}

// permission-mcp.js からの問い合わせ（Unix ソケット側）。ブラウザの回答が届くまでレスポンスを保留する。
async function handleInternalRequest(req, res) {
  if (req.method !== 'POST' || req.url !== '/internal/permission') return deny(res, 404, 'not found');
  const session = sessions.get(req.headers['x-webui-session-id'] || '');
  if (!session) return deny(res, 404, 'no such session');

  let body;
  try {
    body = await readJsonBody(req, 1024 * 1024);
  } catch (e) {
    return deny(res, 400, 'bad body');
  }
  const id = crypto.randomUUID();
  const input = body.input && typeof body.input === 'object' ? body.input : {};
  const decided = new Promise((resolve) => session.pendingPermissions.set(id, { resolve, input, toolName: body.tool_name, toolUseId: body.tool_use_id }));
  broadcast(session, { type: 'webui_permission', id, tool_name: body.tool_name, tool_use_id: body.tool_use_id, input });
  notifyDashboard();
  // claude 側が中断・終了して問い合わせが消えたら、カードを閉じる。
  res.on('close', () => answerPermission(session, id, null));

  const decision = await decided;
  if (decision === null || res.writableEnded || res.destroyed) return;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify(decision));
}

// 処理中の例外を放っておくと未処理の reject で node ごと終わり、動いている会話がすべて止まる。
const serve = (handler) => (req, res) => {
  handler(req, res).catch((err) => {
    console.error(err);
    if (res.headersSent) res.destroy();
    else deny(res, 500, 'internal error');
  });
};
const server = http.createServer(serve(handleRequest));
const internalServer = http.createServer(serve(handleInternalRequest));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const contentTypeOf = (file) => CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

const listenFailed = (err) => {
  console.error(msg(serverLang(), 'log.listenFailed', { detail: err.message }));
  process.exit(1);
};
server.on('error', listenFailed);
internalServer.on('error', listenFailed);

// 保存済みの会話を一覧に戻す。claude は起動せず、発言されたときに --resume で起こす。
for (const meta of store.loadAllMeta()) {
  if (store.isValidSessionId(meta.id) && typeof meta.cwd === 'string') registerSession(meta, null);
}

// ソケットは、同じポートで待ち受けられた（＝同じポートの別のサーバが動いていない）ときだけ作る。
// 残っているのは前回の異常終了の分なので消す。umask で、作った瞬間から本人だけが接続できるようにする。
server.listen(PORT, HOST, () => {
  store.ensureDataDir();
  try {
    fs.unlinkSync(INTERNAL_SOCKET);
  } catch (e) {
    // 無ければよい
  }
  const umask = process.umask(0o177);
  internalServer.listen(INTERNAL_SOCKET);
  process.umask(umask);
  loadModelChoices();
  console.log(msg(serverLang(), 'log.defaultDir', { dir: DEFAULT_DIR }));
  console.log(msg(serverLang(), 'log.url', { url: `http://localhost:${PORT}/?t=${TOKEN}` }));
  if (LAN) {
    for (const address of localAddresses()) {
      console.log(msg(serverLang(), 'log.url', { url: `http://${address}:${PORT}/?t=${TOKEN}` }));
    }
    for (const name of ARGS.allowHosts) {
      console.log(msg(serverLang(), 'log.url', { url: `http://${name}:${PORT}/?t=${TOKEN}` }));
    }
    console.log(msg(serverLang(), 'log.lanWarning'));
  }
});

// 先に process.exit すると claude の終了を見届けられないため、全会話の終了を待ってから抜ける。
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  internalServer.close();
  for (const res of dashboardClients) res.end();
  for (const session of sessions.values()) {
    for (const res of session.clients) res.end();
  }
  await Promise.all([...sessions.values()].map((session) => stopProcess(session, 'shutdown')));
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
