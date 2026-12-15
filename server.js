'use strict';
// codex をブラウザから使うための最小のサーバ。発言のたびに `codex exec --json` を起動し、
// 出力される JSON の行をそのままブラウザへ流す。2回目からは `codex exec resume <thread_id>` で続ける。
// 依存を入れない方針のため Node の標準モジュールだけで書く。
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 8788;
const CODEX = process.env.CODEX_BIN || 'codex';
const DATA_DIR = process.env.WEBUI_DATA_DIR || path.join(os.homedir(), '.codex-webui');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
// 起動のたびに変わる合言葉。localhost だけで待ち受けても、同じマシンの他のユーザーや
// ブラウザで開いた他サイトからの操作は防げないため、全 API で求める。
const TOKEN = crypto.randomBytes(24).toString('hex');

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

// 会話の一覧。thread_id は codex が最初の発言で決めるので、それまでは空。
let sessions = {};
try {
  sessions = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
} catch (e) {
  sessions = {};
}
const saveSessions = () => {
  const tmp = `${SESSIONS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sessions, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, SESSIONS_FILE);
};

// 画面に出した項目は会話ごとの jsonl に残し、画面を開き直したときに最初から並べ直す。
// codex 自身の記録（~/.codex/sessions）は形が版で変わりうるため読まない。
const historyFile = (id) => path.join(DATA_DIR, `${id}.jsonl`);
const readHistory = (id) => {
  try {
    return fs.readFileSync(historyFile(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch (e) {
    return [];
  }
};

const running = new Map(); // 会話 ID → 実行中の codex の子プロセス
const stopped = new Set(); // 停止ボタンで止めた会話 ID
const listeners = new Map(); // 会話 ID → SSE で繋いでいる res の集合

function broadcast(id, event) {
  const set = listeners.get(id);
  if (!set) return;
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of set) res.write(line);
}

function record(id, item) {
  // 応答中に削除した会話は、codex が止まるまでの出力や終了の記録が後から届く。書くと消した記録ファイルができ直す。
  if (!sessions[id]) return;
  fs.appendFileSync(historyFile(id), `${JSON.stringify(item)}\n`, { mode: 0o600 });
  broadcast(id, { type: 'item', item });
}

function touch(session, patch) {
  Object.assign(session, patch, { updatedAt: Date.now() });
  saveSessions();
}

function setRunning(id, value) {
  broadcast(id, { type: 'state', running: value });
}

// 承認を求められると exec は自動で断るため、承認なし（never）にして作業フォルダの中だけ書ける形で動かす。
// 発言は標準入力で渡す。引数で渡すと「-」で始まる発言がオプションとして読まれる。
function codexArgs(session) {
  const args = ['exec', '--json', '--skip-git-repo-check', '-s', 'workspace-write', '-c', 'approval_policy="never"'];
  if (session.threadId) args.push('resume', session.threadId, '-');
  else args.push('-');
  return args;
}

function send(session, text) {
  const id = session.id;
  record(id, { kind: 'user', text, at: Date.now() });
  if (!session.title) touch(session, { title: text.split('\n')[0].slice(0, 80) });
  else touch(session, {});

  const child = spawn(CODEX, codexArgs(session), { cwd: session.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  running.set(id, child);
  setRunning(id, true);
  // 読み切る前に codex が終わると書き込みが EPIPE で失敗する。受けないとサーバごと落ちる。終わったことは close の方で記録する。
  child.stdin.on('error', () => {});
  child.stdin.end(text);

  let buffer = '';
  let stderrTail = '';
  let failed = false;
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch (e) {
        continue;
      }
      handleEvent(session, ev, () => { failed = true; });
    }
  });
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
  });
  child.on('error', (err) => {
    record(id, { kind: 'error', text: `codex を起動できませんでした (${err.message})`, at: Date.now() });
  });
  child.on('close', (code, signal) => {
    running.delete(id);
    // codex は SIGTERM を受けるとシグナルではなく終了コード 1 で終わるため、止めたかどうかは自分で覚えておく。
    if (stopped.delete(id) || signal) record(id, { kind: 'notice', text: '止めました', at: Date.now() });
    else if (code !== 0 && !failed) {
      record(id, { kind: 'error', text: `codex が終了コード ${code} で終わりました\n${stderrTail.trim()}`, at: Date.now() });
    }
    touch(session, {});
    setRunning(id, false);
  });
}

function handleEvent(session, ev, markFailed) {
  const id = session.id;
  if (ev.type === 'thread.started' && ev.thread_id && !session.threadId) {
    touch(session, { threadId: ev.thread_id });
    return;
  }
  if (ev.type === 'item.started' && ev.item) {
    broadcast(id, { type: 'progress', item: ev.item });
    return;
  }
  if (ev.type === 'item.completed' && ev.item) {
    const it = ev.item;
    if (it.type === 'agent_message') record(id, { kind: 'agent', text: it.text || '', at: Date.now() });
    else if (it.type === 'reasoning') record(id, { kind: 'reasoning', text: it.text || '', at: Date.now() });
    else if (it.type === 'command_execution') {
      record(id, { kind: 'command', command: it.command, output: it.aggregated_output || '', exitCode: it.exit_code, at: Date.now() });
    } else if (it.type === 'file_change') {
      record(id, { kind: 'files', changes: it.changes || [], at: Date.now() });
    } else if (it.type === 'error') record(id, { kind: 'notice', text: it.message || '', at: Date.now() });
    else record(id, { kind: 'other', text: JSON.stringify(it), at: Date.now() });
    return;
  }
  if (ev.type === 'turn.completed' && ev.usage) {
    touch(session, { usage: ev.usage });
    return;
  }
  if (ev.type === 'turn.failed' || ev.type === 'error') {
    const message = ev.error?.message || ev.message || '';
    // 失敗するときは error と turn.failed が同じ文で続けて来るため、片方だけ出す。
    if (ev.type === 'turn.failed') {
      markFailed();
      record(id, { kind: 'error', text: message, at: Date.now() });
    }
  }
}

function tokenMatches(given) {
  if (typeof given !== 'string' || given.length !== TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(TOKEN));
}

// DNS リバインディング対策のため、Host は localhost の名前だけを通す。
function hostAllowed(host) {
  const m = /^([a-z0-9.-]+)(:\d{1,5})?$/i.exec(host || '');
  return Boolean(m) && ['localhost', '127.0.0.1'].includes(m[1].toLowerCase());
}

function deny(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readJsonBody(req, limit = 1024 * 1024) {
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
        if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
        resolve(body);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const STATIC_FILES = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/chat': ['chat.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/common.js': ['common.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/chat.js': ['chat.js', 'text/javascript; charset=utf-8'],
};

const summary = (s) => ({
  id: s.id, cwd: s.cwd, title: s.title || '', threadId: s.threadId || '',
  running: running.has(s.id), createdAt: s.createdAt, updatedAt: s.updatedAt,
});

async function handle(req, res) {
  if (!hostAllowed(req.headers.host)) return deny(res, 403, 'bad host');
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method === 'GET' && STATIC_FILES[p]) {
    const [file, type] = STATIC_FILES[p];
    fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
      if (err) return deny(res, 404, 'not found');
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(data);
    });
    return;
  }

  if (!p.startsWith('/api/')) return deny(res, 404, 'not found');
  // EventSource はヘッダを付けられないため、SSE だけはクエリの合言葉も受ける。
  const given = req.headers['x-webui-token'] || url.searchParams.get('t');
  if (!tokenMatches(given)) return deny(res, 403, 'bad token');
  // 他サイトのページからの送信（CSRF）を弾く。
  if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) return deny(res, 403, 'bad origin');

  if (req.method === 'GET' && p === '/api/sessions') {
    const list = Object.values(sessions).sort((a, b) => b.updatedAt - a.updatedAt).map(summary);
    return json(res, 200, { sessions: list });
  }

  if (req.method === 'POST' && p === '/api/sessions') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? path.resolve(body.cwd.trim().replace(/^~(?=$|\/)/, os.homedir())) : '';
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return json(res, 400, { error: 'フォルダが見つかりません' });
    const now = Date.now();
    const session = { id: crypto.randomUUID(), cwd, title: '', threadId: '', createdAt: now, updatedAt: now };
    sessions[session.id] = session;
    saveSessions();
    return json(res, 201, summary(session));
  }

  const m = /^\/api\/sessions\/([0-9a-f-]{36})(\/(events|send|stop))?$/.exec(p);
  const session = m && sessions[m[1]];
  if (!session) return deny(res, 404, 'not found');
  const action = m[3] || '';

  if (req.method === 'GET' && action === 'events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'hello', session: summary(session), history: readHistory(session.id) })}\n\n`);
    if (!listeners.has(session.id)) listeners.set(session.id, new Set());
    listeners.get(session.id).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      listeners.get(session.id)?.delete(res);
    });
    return;
  }

  if (req.method === 'POST' && action === 'send') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return deny(res, 400, 'empty');
    if (running.has(session.id)) return json(res, 409, { error: '返事を待っています' });
    send(session, text);
    return json(res, 202, {});
  }

  if (req.method === 'POST' && action === 'stop') {
    const child = running.get(session.id);
    if (child) {
      stopped.add(session.id);
      child.kill('SIGTERM');
    }
    return json(res, 202, {});
  }

  if (req.method === 'DELETE' && !action) {
    running.get(session.id)?.kill('SIGTERM');
    delete sessions[session.id];
    saveSessions();
    fs.rmSync(historyFile(session.id), { force: true });
    return json(res, 200, {});
  }

  return deny(res, 404, 'not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) deny(res, 500, 'error');
    else res.end();
  });
});

const shutdown = () => {
  for (const child of running.values()) child.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, '127.0.0.1', () => {
  console.log(`codex-webui: http://localhost:${PORT}/?t=${TOKEN}`);
});
