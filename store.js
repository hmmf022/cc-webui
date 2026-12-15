'use strict';

// 会話の一覧情報と、Claude Code の保存ファイルに残らない画面用の記録だけを持つ。
// 会話の本文は Claude Code が ~/.claude/projects/ に保存しているため二重に持たず、表示時にそこから読む。
const fs = require('fs');
const os = require('os');
const path = require('path');
const attachments = require('./attachments');

const DATA_DIR = path.resolve(process.env.WEBUI_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'cc-webui', 'sessions'));
const CLAUDE_PROJECTS_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

// 会話 ID はファイルパスに使うため、UUID 以外は受け付けない（パストラバーサル対策）。
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isValidSessionId = (id) => typeof id === 'string' && SESSION_ID.test(id);

// 画面用の記録のうち保存するもの。本文（発言・返答・道具）は Claude Code 側にあるので持たない。
const UI_EVENT_TYPES = new Set(['webui_permission_answered', 'result', 'webui_interrupt_requested', 'webui_exit']);

const sessionDir = (id) => path.join(DATA_DIR, id);

function ensureDir(dir) {
  // 会話の内容に関わる情報なので本人以外は読めないようにする。
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function saveMeta(meta) {
  ensureDir(sessionDir(meta.id));
  const file = path.join(sessionDir(meta.id), 'meta.json');
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// 完全に削除するときに、この画面だけの記録（meta.json と ui-events.jsonl）を消す。
// Claude Code の会話記録は消さないので、session_id で一覧に戻せる。
function deleteSessionRecords(id) {
  if (!isValidSessionId(id)) return;
  fs.rmSync(sessionDir(id), { recursive: true, force: true });
}

// 使用量の枠はアカウント全体の値なので、会話ごとではなく1つだけ持つ。
// 会話の一覧は会話の ID の形をした名前しか読まないため、同じフォルダに置いても混ざらない。
const limitsFile = () => path.join(DATA_DIR, 'rate-limits.json');

const ensureDataDir = () => fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

// permission-mcp.js からの問い合わせを受ける Unix ソケット。ポートごとに分け、同じフォルダで2つ起動しても混ざらない。
const internalSocketPath = (port) => path.join(DATA_DIR, `internal-${port}.sock`);

function saveRateLimits(limits) {
  ensureDataDir();
  const tmp = `${limitsFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(limits), { mode: 0o600 });
  fs.renameSync(tmp, limitsFile());
}

function loadRateLimits() {
  try {
    return JSON.parse(fs.readFileSync(limitsFile(), 'utf8'));
  } catch (e) {
    return null;
  }
}

function loadAllMeta() {
  if (!fs.existsSync(DATA_DIR)) return [];
  const metas = [];
  for (const id of fs.readdirSync(DATA_DIR)) {
    if (!isValidSessionId(id)) continue;
    try {
      metas.push(JSON.parse(fs.readFileSync(path.join(sessionDir(id), 'meta.json'), 'utf8')));
    } catch (e) {
      // 壊れた meta は一覧に出さない。手で直せるようファイルは残す。
    }
  }
  return metas;
}

// num_turns は、画面が「何もしなかったターン」の行を出さない判定に使う（app.js の result）。
// そうしたターンでも /compact のように金額が増えることがあり、合計金額のために結果自体は残す。
function compactUiEvent(event) {
  if (event.type === 'result') {
    return { type: 'result', subtype: event.subtype, duration_ms: event.duration_ms, total_cost_usd: event.total_cost_usd, num_turns: event.num_turns };
  }
  return event;
}

function appendUiEvent(id, event) {
  if (!UI_EVENT_TYPES.has(event.type)) return;
  ensureDir(sessionDir(id));
  const line = JSON.stringify({ ...compactUiEvent(event), ts: new Date().toISOString() });
  fs.appendFileSync(path.join(sessionDir(id), 'ui-events.jsonl'), line + '\n', { mode: 0o600 });
}

function readJsonLines(file) {
  const events = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      events.push(JSON.parse(line));
    } catch (e) {
      // 書き込み途中の行などは飛ばす。
    }
  }
  return events;
}

function readUiEvents(id) {
  const file = path.join(sessionDir(id), 'ui-events.jsonl');
  return fs.existsSync(file) ? readJsonLines(file) : [];
}

// 分岐した会話に、分岐したターンの終わりまでの画面用の記録（許可カードの答え・所要時間）を写す。
// claude が写す会話記録の行は元の時刻のままなので、時刻で並べ直すと元の会話と同じ位置に出る。
// ターンの終わりは、分岐点の返答の後で最初の result。
function copyUiEventsUntil(fromId, toId, since) {
  const events = readUiEvents(fromId);
  const end = events.find((ev) => ev.type === 'result' && ev.ts >= since);
  const until = end ? end.ts : since;
  const lines = events.filter((ev) => ev.ts <= until).map((ev) => JSON.stringify(ev) + '\n');
  if (lines.length === 0) return;
  ensureDir(sessionDir(toId));
  fs.writeFileSync(path.join(sessionDir(toId), 'ui-events.jsonl'), lines.join(''), { mode: 0o600 });
}

// 会話記録から、本体の会話の Claude の返答の行を uuid で探す（分岐点の確かめに使う）。
function findAssistantRecord(file, uuid) {
  return readJsonLines(file).find((r) => r.uuid === uuid && r.type === 'assistant' && !r.isSidechain) || null;
}

// Claude Code の保存場所のフォルダ名は、作業フォルダのパスの英数字以外を '-' にしたもの（手元 124 件中 122 件で一致を確認。
// 残り 2 件はフォルダの移動・改名）。日本語などは全部 '-' になるため、別のフォルダが同じ名前になることがある。
const encodeProjectDir = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function findTranscript(id, cwd) {
  if (cwd) {
    const expected = path.join(CLAUDE_PROJECTS_DIR, encodeProjectDir(cwd), `${id}.jsonl`);
    if (fs.existsSync(expected)) return expected;
  }
  if (!fs.existsSync(CLAUDE_PROJECTS_DIR)) return null;
  for (const dir of fs.readdirSync(CLAUDE_PROJECTS_DIR)) {
    const file = path.join(CLAUDE_PROJECTS_DIR, dir, `${id}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

const isDirectory = (dir) => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (e) {
    return false;
  }
};

// ターミナルの会話を ID で追加するときに、元の作業フォルダを割り出す。
// 記録に残る cwd のうち、保存場所のフォルダ名と一致し、今も存在するものを候補にする。
function detectFolderCandidates(id) {
  const file = findTranscript(id, null);
  if (!file) return { found: false, candidates: [] };
  const projectDirName = path.basename(path.dirname(file));
  const cwds = new Set();
  // 会話の名前。ターミナルの Claude Code が自動で付けるもの（agent-name）を優先し、無ければ /rename などで
  // 付けたもの（custom-title）を使う。どちらも付け直すたびに行が足されるため、最後の行を取る。
  let agentName = '';
  let customTitle = '';
  for (const record of readJsonLines(file)) {
    if (typeof record.cwd === 'string') cwds.add(record.cwd);
    if (record.type === 'agent-name' && typeof record.agentName === 'string') agentName = record.agentName;
    if (record.type === 'custom-title' && typeof record.customTitle === 'string') customTitle = record.customTitle;
  }
  const candidates = [...cwds].filter((cwd) => encodeProjectDir(cwd) === projectDirName && isDirectory(cwd));
  // 一覧の題名には、Web UI の会話と同じく最初の発言を使う。読めなくても追加はできる。
  let title = '';
  try {
    const first = transcriptToEvents(file).find((ev) => ev.type === 'webui_user');
    if (first) title = (first.text.trim().split('\n')[0] || (first.attachments ? first.attachments[0].name : '')).slice(0, 80);
  } catch (e) {
    title = '';
  }
  return { found: true, candidates, title, name: agentName || customTitle };
}

// <task-notification> や <command-name>、[Request interrupted by user] などは Claude Code が差し込む行で、
// 本人の発言ではない。中断は画面側の記録（中断しました）で表す。
// [Image: source: …] は、発言に入れた画像の控えの場所を claude が書き足す行（添付は別に出す）。
// タグは会話記録に実際に出てくるものに限る。'<' だけで見ると、HTML などで始まる本人の発言まで消える。
// pasted_content はターミナルで貼り付けた本人の発言だが、タグごと生で出るため隠す。
const INJECTED_TAG = /^<(task-notification|system-reminder|attachments|pasted_content|command-(name|message|args)|local-command-(caveat|stdout|stderr)|bash-(input|stdout|stderr))[\s>]/;
const isInjectedText = (text) => {
  const t = text.trimStart();
  return INJECTED_TAG.test(t) || t.startsWith('[Request interrupted') || t.startsWith('[Image: source:');
};

// Claude Code 内部ファイルの行を、画面が受け取る stream-json と同じ形のイベントに変換する。
// やり取りの行の message.content は stream-json と同じ形であることを実機で確認済み。
// 別のセッションから SendMessage で届いたメッセージ。会話記録には isMeta の発言として、
// 送り手の名前と本文（origin）付きで残る。claude の出力には流れないため、記録から読む。
function peerMessage(record) {
  const origin = record && record.type === 'user' && !record.isSidechain ? record.origin : null;
  if (!origin || origin.kind !== 'peer' || typeof origin.body !== 'string') return null;
  return { type: 'webui_peer', uuid: record.uuid, from: String(origin.from || ''), name: String(origin.name || ''), body: origin.body, ts: record.timestamp || '' };
}

// 会話記録の offset バイト目以降から、届いたメッセージを読む。書きかけの最後の行は次回に回す。
function readPeerMessagesSince(file, offset) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch (e) {
    return { events: [], offset };
  }
  if (size <= offset) return { events: [], offset: Math.min(offset, size) };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return { events: [], offset };
    const events = [];
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      try {
        const ev = peerMessage(JSON.parse(line));
        if (ev) events.push(ev);
      } catch (e) {
        // 壊れた行は読み飛ばす。
      }
    }
    return { events, offset: offset + end + 1 };
  } finally {
    fs.closeSync(fd);
  }
}

// 直前の応答に実際に使われたモデルと effort。会話記録の応答ごとの行に model（message.model）と effort が残る。
// 記録は長くなるため末尾だけを読み、サブエージェントの行（isSidechain）と、claude が作るエラー表示の行
// （model が <synthetic>）は飛ばす。effort に対応しないモデルでは effort が無い。
const LAST_USED_TAIL = 1024 * 1024;
function lastUsedModel(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - LAST_USED_TAIL);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"assistant"')) continue;
      let record;
      try {
        record = JSON.parse(lines[i]);
      } catch (e) {
        continue;
      }
      const model = record && record.type === 'assistant' && !record.isSidechain && record.message && record.message.model;
      if (typeof model !== 'string' || model === '' || model.startsWith('<')) continue;
      return { model, effort: typeof record.effort === 'string' ? record.effort : '' };
    }
  } catch (e) {
    // 読めなければ分からないまま
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return null;
}

// スラッシュコマンドは、打った行が <command-name>/context</command-name>… の形の発言として残る。
// 応答中の画面では打ったままの行が出ているので、再読み込みでも「/context 引数」の形に戻して出す。
function slashCommandText(text) {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
  return [name[1].trim(), args ? args[1].trim() : ''].filter(Boolean).join(' ');
}

// コマンドの出力（/context など）は system の local_command として <local-command-stdout> に包んで残る。
// 応答中の画面では Claude の発言として流れてくるので、同じ形にする。
function localCommandOutput(record) {
  if (record.type !== 'system' || record.subtype !== 'local_command' || typeof record.content !== 'string') return null;
  const text = record.content.replace(/<\/?local-command-(stdout|stderr)>/g, '').trim();
  return text ? { type: 'assistant', message: { content: [{ type: 'text', text }] }, ts: record.timestamp || '' } : null;
}

// 応答の途中に届き、その場で読まれた発言。通常の発言の行ではなく attachment の行として、送った時刻付きで残る（2.1.347 で確認）。
// 読まれる前に応答が終わった発言は、次の応答の通常の発言の行になるため、ここには来ない。
function queuedPrompt(record) {
  const queued = record.type === 'attachment' ? record.attachment : null;
  if (!queued || queued.type !== 'queued_command') return null;
  return typeof queued.prompt === 'string' || Array.isArray(queued.prompt) ? queued.prompt : null;
}

// 圧縮の区切り。応答中に流れる system の compact_boundary と同じ形にする（記録ではキー名が camelCase）。
function compactBoundary(record) {
  if (record.type !== 'system' || record.subtype !== 'compact_boundary') return null;
  const meta = record.compactMetadata || {};
  return {
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: meta.trigger, pre_tokens: meta.preTokens, post_tokens: meta.postTokens },
    ts: record.timestamp || '',
  };
}

// until を渡すと、その uuid の行までで読むのをやめる（分岐した会話の、最初の発言より前の表示に使う）。
function transcriptToEvents(file, until = null) {
  const events = [];
  let reachedEnd = false;
  for (const record of readJsonLines(file)) {
    if (reachedEnd) break;
    if (until && record.uuid === until) reachedEnd = true;
    const peer = peerMessage(record);
    if (peer) {
      events.push(peer);
      continue;
    }
    // 圧縮の要約は、本人の発言ではなく Claude に渡す引き継ぎ文。
    if (record.isSidechain || record.isMeta || record.isCompactSummary) continue;
    const output = localCommandOutput(record) || compactBoundary(record);
    if (output) {
      events.push(output);
      continue;
    }
    const queued = queuedPrompt(record);
    if (!queued && (!record.message || (record.type !== 'user' && record.type !== 'assistant'))) continue;
    const content = queued || record.message.content;
    const ts = record.timestamp || '';
    if (record.type === 'assistant') {
      // 中断後の再開時に Claude Code が穴埋めで書く返答（No response requested. 等）。
      // 再開した位置に出るため中断の印にはならない。中断は画面側の記録（中断しました）で表す。
      if (record.message.model === '<synthetic>') continue;
      // usage は画面のコンテキスト使用量の表示に使う。uuid は会話の分岐点に使う。
      if (Array.isArray(content)) events.push({ type: 'assistant', uuid: record.uuid, message: { content, usage: record.message.usage }, ts });
      continue;
    }
    const command = typeof content === 'string' ? slashCommandText(content) : null;
    if (command) {
      events.push({ type: 'webui_user', text: command, ts });
    } else if (typeof content === 'string') {
      if (!isInjectedText(content)) events.push({ type: 'webui_user', text: content, ts });
    } else if (Array.isArray(content)) {
      const texts = content.filter((b) => b.type === 'text' && !isInjectedText(b.text)).map((b) => b.text);
      const files = content.filter((b) => b.type === 'text').flatMap((b) => attachments.parseNote(b.text) || []);
      if (texts.length || files.length) {
        events.push({ type: 'webui_user', text: texts.join('\n'), ...(files.length ? { attachments: files } : {}), ts });
      }
      const results = content.filter((b) => b.type === 'tool_result');
      if (results.length) events.push({ type: 'user', message: { content: results }, ts });
    }
  }
  return events;
}

// 過去のやり取りを、Claude Code の保存ファイル（本文）と画面用の記録（カード・所要時間・中断）から組み立てる。
function rebuildHistory(meta) {
  const uiEvents = readUiEvents(meta.id);
  let transcriptEvents = [];
  let notice = null;
  try {
    const file = findTranscript(meta.id, meta.cwd);
    // 分岐した会話は、最初の発言で claude が記録を写すまで自分の記録がない。それまでは元の会話の記録を分岐点まで出す。
    const forkSource = !file && !meta.hasConversation && meta.forkFrom ? findTranscript(meta.forkFrom.id, meta.cwd) : null;
    if (file) transcriptEvents = transcriptToEvents(file);
    else if (forkSource) transcriptEvents = transcriptToEvents(forkSource, meta.forkFrom.at);
    else if (meta.hasConversation) notice = { key: 'noTranscript' };
  } catch (e) {
    notice = { key: 'transcriptError', detail: e.message };
  }

  // 許可カードは、同じ呼び出し ID の道具の直後に置く。カードの中身は道具の入力から取る。
  const answers = new Map();
  const timeline = [];
  for (const ev of uiEvents) {
    if (ev.type === 'webui_permission_answered' && ev.tool_use_id) answers.set(ev.tool_use_id, ev);
    else timeline.push(ev);
  }
  timeline.push(...transcriptEvents);
  timeline.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  const history = [];
  if (notice) history.push({ type: 'webui_notice', ...notice });
  for (const ev of timeline) {
    history.push(ev);
    if (ev.type !== 'assistant') continue;
    for (const block of ev.message.content) {
      if (block.type === 'tool_use' && answers.has(block.id)) {
        history.push({ type: 'webui_permission', id: block.id, tool_name: block.name, tool_use_id: block.id, input: block.input });
        const { decision, answers: given, feedback } = answers.get(block.id);
        history.push({ type: 'webui_permission_answered', id: block.id, decision, answers: given, feedback });
      }
    }
  }
  return history;
}

module.exports = {
  ensureDataDir,
  internalSocketPath,
  isValidSessionId,
  isDirectory,
  saveMeta,
  deleteSessionRecords,
  loadAllMeta,
  saveRateLimits,
  loadRateLimits,
  appendUiEvent,
  copyUiEventsUntil,
  findAssistantRecord,
  findTranscript,
  detectFolderCandidates,
  rebuildHistory,
  readPeerMessagesSince,
  lastUsedModel,
};
