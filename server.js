'use strict';

// 依存パッケージを入れない（サプライチェーン対策）。Node 標準モジュールだけで書く。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8787);
const DEFAULT_DIR = path.resolve(process.argv[2] || process.cwd());
const TOKEN = crypto.randomBytes(24).toString('hex');
// permission-mcp.js 専用。ブラウザ用と分け、ブラウザ側から許可の問い合わせを偽装できないようにする。
const INTERNAL_TOKEN = crypto.randomBytes(24).toString('hex');
const PUBLIC_DIR = path.join(__dirname, 'public');
const IDLE_STOP_MS = Number(process.env.WEBUI_IDLE_STOP_SECONDS || 600) * 1000;

// 0.0.0.0 にしない。外に出さない前提のため loopback だけで待ち受ける。
const HOST = '127.0.0.1';
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));

const STATIC_FILES = {
  '/chat': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const isDirectory = (dir) => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (e) {
    return false;
  }
};

if (!isDirectory(DEFAULT_DIR)) {
  console.error(`作業フォルダが存在しません: ${DEFAULT_DIR}`);
  process.exit(1);
}

// 会話 ID は claude の session_id と同じ値。新しい会話は --session-id で ID を先に決めて起動し、
// 止めた会話は --resume で起こし直す（どちらも ID は変わらないことを実機で確認済み）。
const sessions = new Map();

function createSession(id, cwd) {
  const session = {
    id,
    cwd,
    proc: null,
    // 会話ファイルは最初のターンが始まるまで作られない。それまでは --resume できない。
    hasConversation: false,
    turnActive: false,
    stopping: false,
    // ブラウザ再読み込み時に会話を復元できるよう、claude の出力をすべて保持して再送する。
    history: [],
    clients: new Set(),
    // 回答待ちの許可問い合わせ。id → { resolve, input }。
    pendingPermissions: new Map(),
    lastActivity: Date.now(),
  };
  sessions.set(id, session);
  return session;
}

function broadcast(session, event) {
  session.history.push(event);
  session.lastActivity = Date.now();
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of session.clients) res.write(data);
}

const isRunning = (session) => session.proc !== null && session.proc.exitCode === null && session.proc.signalCode === null;

// ターミナルの auto モードと同じく、確認が要る操作だけ permission-mcp.js 経由でブラウザに聞く。
// --strict-mcp-config は付けない。作業フォルダやユーザー設定の MCP サーバもターミナルと同じく使えるようにするため。
function startProcess(session) {
  const proc = spawn(
    'claude',
    [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      ...(session.hasConversation ? ['--resume', session.id] : ['--session-id', session.id]),
      '--permission-mode', 'auto',
      '--mcp-config', JSON.stringify({
        mcpServers: {
          webui: {
            command: process.execPath,
            args: [path.join(__dirname, 'permission-mcp.js')],
            env: {
              WEBUI_PORT: String(PORT),
              WEBUI_INTERNAL_TOKEN: INTERNAL_TOKEN,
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
  session.stopping = false;
  session.turnActive = false;

  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    try {
      const event = JSON.parse(line);
      // ターンは init で始まり result で終わる。バックグラウンド作業の完了通知でも
      // 発言なしにターンが始まるため、送信の有無ではなく出力で判定する。
      if (event.type === 'system' && event.subtype === 'init') {
        session.turnActive = true;
        session.hasConversation = true;
      }
      if (event.type === 'result') session.turnActive = false;
      broadcast(session, event);
    } catch (e) {
      broadcast(session, { type: 'webui_raw', text: line });
    }
  });
  readline.createInterface({ input: proc.stderr }).on('line', (line) => {
    broadcast(session, { type: 'webui_stderr', text: line });
  });
  proc.on('exit', (code, signal) => {
    session.turnActive = false;
    cancelPendingPermissions(session, '会話のプロセスが終了しました。');
    broadcast(session, { type: 'webui_exit', code, signal, intentional: session.stopping });
  });
  proc.on('error', (err) => {
    broadcast(session, { type: 'webui_exit', code: null, signal: null, error: err.message });
  });
}

function stopProcess(session) {
  if (!isRunning(session)) return Promise.resolve();
  session.stopping = true;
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

function answerPermission(session, id, decision, label) {
  const pending = session.pendingPermissions.get(id);
  if (!pending) return false;
  session.pendingPermissions.delete(id);
  pending.resolve(decision);
  broadcast(session, { type: 'webui_permission_answered', id, decision: label || (decision ? decision.behavior : 'cancelled') });
  return true;
}

function cancelPendingPermissions(session, message) {
  for (const id of [...session.pendingPermissions.keys()]) {
    answerPermission(session, id, { behavior: 'deny', message }, 'cancelled');
  }
}

// 開いているタブがなく応答もしていない会話は、claude を止めてメモリを空ける。次の発言で --resume する。
setInterval(() => {
  const now = Date.now();
  for (const session of sessions.values()) {
    if (isRunning(session) && !session.turnActive && session.pendingPermissions.size === 0
      && session.clients.size === 0 && now - session.lastActivity > IDLE_STOP_MS) {
      stopProcess(session);
    }
  }
}, Math.min(60 * 1000, IDLE_STOP_MS)).unref();

function tokenMatches(given, expected = TOKEN) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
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
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// ブラウザからの操作系リクエストの共通検査。他サイトのページからの送信（CSRF）を Origin と合言葉で弾く。
function checkBrowserPost(req, res) {
  if (!ALLOWED_ORIGINS.has(req.headers.origin || '')) {
    deny(res, 403, 'bad origin');
    return false;
  }
  if (!tokenMatches(req.headers['x-webui-token'])) {
    deny(res, 403, 'bad token');
    return false;
  }
  return true;
}

function findSession(url, res) {
  const session = sessions.get(url.searchParams.get('s') || '');
  if (!session) deny(res, 404, 'no such session');
  return session;
}

const server = http.createServer(async (req, res) => {
  // DNS リバインディング対策。攻撃者ドメインを 127.0.0.1 に向けられても Host が一致しない。
  if (!ALLOWED_HOSTS.has(req.headers.host || '')) return deny(res, 403, 'bad host');

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && STATIC_FILES[url.pathname]) {
    const [file, type] = STATIC_FILES[url.pathname];
    res.writeHead(200, {
      'Content-Type': type,
      // claude の出力に HTML が混ざっても実行されないよう、外部読み込みとインラインスクリプトを禁止する。
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    return fs.createReadStream(path.join(PUBLIC_DIR, file)).pipe(res);
  }

  if (req.method === 'GET' && url.pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  // ダッシュボードができるまでの仮の入口。既定のフォルダで新しい会話を作り、そのチャット画面へ移す。
  // 会話を作る副作用があるため合言葉を確認する。
  if (req.method === 'GET' && url.pathname === '/') {
    const t = url.searchParams.get('t');
    if (!tokenMatches(t)) return deny(res, 403, 'bad token');
    const session = createSession(crypto.randomUUID(), DEFAULT_DIR);
    startProcess(session);
    res.writeHead(302, { Location: `/chat?t=${encodeURIComponent(t)}&s=${session.id}` });
    return res.end();
  }

  // EventSource はヘッダを付けられないため /events だけクエリで合言葉を受け取る。
  if (req.method === 'GET' && url.pathname === '/events') {
    if (!tokenMatches(url.searchParams.get('t'))) return deny(res, 403, 'bad token');
    const session = findSession(url, res);
    if (!session) return;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'webui_hello', id: session.id, cwd: session.cwd, running: isRunning(session) })}\n\n`);
    for (const event of session.history) res.write(`data: ${JSON.stringify(event)}\n\n`);
    session.clients.add(res);
    session.lastActivity = Date.now();
    req.on('close', () => {
      session.clients.delete(res);
      session.lastActivity = Date.now();
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/send') {
    if (!checkBrowserPost(req, res)) return;
    const session = findSession(url, res);
    if (!session) return;

    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const text = typeof body.text === 'string' ? body.text : '';
    if (text.trim() === '') return deny(res, 400, 'empty');

    // 止めた会話・異常終了した会話は、発言したときに起こし直す。
    if (!isRunning(session)) startProcess(session);
    const message = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
    // claude の stdout には自分の発言が出てこないため、画面表示用に自分で流す。
    broadcast(session, { type: 'webui_user', text });
    session.proc.stdin.write(JSON.stringify(message) + '\n');
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'POST' && url.pathname === '/permission') {
    if (!checkBrowserPost(req, res)) return;
    const session = findSession(url, res);
    if (!session) return;

    let body;
    try {
      body = await readJsonBody(req, 64 * 1024);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const pending = session.pendingPermissions.get(body.id);
    if (!pending) return deny(res, 404, 'no such permission request');
    const decision = body.allow === true
      ? { behavior: 'allow', updatedInput: pending.input }
      : { behavior: 'deny', message: 'ユーザーがブラウザで拒否しました。' };
    answerPermission(session, body.id, decision);
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'POST' && url.pathname === '/interrupt') {
    if (!checkBrowserPost(req, res)) return;
    const session = findSession(url, res);
    if (!session) return;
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
    cancelPendingPermissions(session, 'ユーザーが中断しました。');
    res.writeHead(204);
    return res.end();
  }

  // permission-mcp.js からの問い合わせ。ブラウザの回答が届くまでレスポンスを保留する。
  if (req.method === 'POST' && url.pathname === '/internal/permission') {
    // ブラウザからの POST には必ず Origin が付く。付いていれば内部呼び出しではない。
    if (req.headers.origin !== undefined) return deny(res, 403, 'not internal');
    if (!tokenMatches(req.headers['x-webui-internal-token'], INTERNAL_TOKEN)) return deny(res, 403, 'bad token');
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
    const decided = new Promise((resolve) => session.pendingPermissions.set(id, { resolve, input }));
    broadcast(session, { type: 'webui_permission', id, tool_name: body.tool_name, tool_use_id: body.tool_use_id, input });
    // claude 側が中断・終了して問い合わせが消えたら、カードを閉じる。
    res.on('close', () => answerPermission(session, id, null));

    const decision = await decided;
    if (decision === null || res.writableEnded || res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(decision));
  }

  deny(res, 404, 'not found');
});

server.on('error', (err) => {
  console.error(`待ち受けに失敗しました: ${err.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`既定の作業フォルダ: ${DEFAULT_DIR}`);
  console.log(`開く URL:          http://localhost:${PORT}/?t=${TOKEN}`);
});

// 先に process.exit すると claude の終了を見届けられないため、全会話の終了を待ってから抜ける。
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  for (const session of sessions.values()) {
    for (const res of session.clients) res.end();
  }
  await Promise.all([...sessions.values()].map(stopProcess));
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
