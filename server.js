'use strict';

// 依存パッケージを入れない（サプライチェーン対策）。Node 標準モジュールだけで書く。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8787);
const WORK_DIR = path.resolve(process.argv[2] || process.cwd());
const TOKEN = crypto.randomBytes(24).toString('hex');
// permission-mcp.js 専用。ブラウザ用と分け、ブラウザ側から許可の問い合わせを偽装できないようにする。
const INTERNAL_TOKEN = crypto.randomBytes(24).toString('hex');
const PUBLIC_DIR = path.join(__dirname, 'public');

// 0.0.0.0 にしない。外に出さない前提のため loopback だけで待ち受ける。
const HOST = '127.0.0.1';
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

if (!fs.existsSync(WORK_DIR) || !fs.statSync(WORK_DIR).isDirectory()) {
  console.error(`作業フォルダが存在しません: ${WORK_DIR}`);
  process.exit(1);
}

// ブラウザ再読み込み時に会話を復元できるよう、claude の出力をすべて保持して再送する。
const history = [];
const clients = new Set();

function broadcast(event) {
  history.push(event);
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
}

// 起動したまま保持し、stream-json で複数ターンを流し込む（1 サーバ起動 = 1 会話）。
// ターミナルの auto モードと同じく、確認が要る操作だけ permission-mcp.js 経由でブラウザに聞く。
// --strict-mcp-config は付けない。作業フォルダやユーザー設定の MCP サーバもターミナルと同じく使えるようにするため。
// ポート使用中で listen に失敗したときに claude だけ起動して残さないよう、listen 成功後に起動する。
let claude = null;
let turnActive = false;
function startClaude() {
  claude = spawn(
    'claude',
    [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'auto',
      '--mcp-config', JSON.stringify({
        mcpServers: {
          webui: {
            command: process.execPath,
            args: [path.join(__dirname, 'permission-mcp.js')],
            env: { WEBUI_PORT: String(PORT), WEBUI_INTERNAL_TOKEN: INTERNAL_TOKEN },
          },
        },
      }),
      '--permission-prompt-tool', 'mcp__webui__approve',
    ],
    { cwd: WORK_DIR, stdio: ['pipe', 'pipe', 'pipe'] },
  );

  readline.createInterface({ input: claude.stdout }).on('line', (line) => {
    try {
      const event = JSON.parse(line);
      // ターンは init で始まり result で終わる。バックグラウンド作業の完了通知でも
      // 発言なしにターンが始まるため、送信の有無ではなく出力で判定する。
      if (event.type === 'system' && event.subtype === 'init') turnActive = true;
      if (event.type === 'result') turnActive = false;
      broadcast(event);
    } catch (e) {
      broadcast({ type: 'webui_raw', text: line });
    }
  });
  readline.createInterface({ input: claude.stderr }).on('line', (line) => {
    broadcast({ type: 'webui_stderr', text: line });
  });
  claude.on('exit', (code, signal) => {
    broadcast({ type: 'webui_exit', code, signal });
  });
  claude.on('error', (err) => {
    broadcast({ type: 'webui_exit', code: null, signal: null, error: err.message });
  });
}

// 回答待ちの許可問い合わせ。id → { resolve, input }。
const pendingPermissions = new Map();

function answerPermission(id, decision, label) {
  const pending = pendingPermissions.get(id);
  if (!pending) return false;
  pendingPermissions.delete(id);
  pending.resolve(decision);
  broadcast({ type: 'webui_permission_answered', id, decision: label || (decision ? decision.behavior : 'cancelled') });
  return true;
}

const claudeRunning = () => claude !== null && claude.exitCode === null && claude.signalCode === null;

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
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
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

  // 以降は操作系。他サイトのページからの送信（CSRF）を合言葉で弾く。
  // EventSource はヘッダを付けられないため /events だけクエリで受け取る。
  if (req.method === 'GET' && url.pathname === '/events') {
    if (!tokenMatches(url.searchParams.get('t'))) return deny(res, 403, 'bad token');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'webui_hello', cwd: WORK_DIR })}\n\n`);
    for (const event of history) res.write(`data: ${JSON.stringify(event)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/send') {
    if (!ALLOWED_ORIGINS.has(req.headers.origin || '')) return deny(res, 403, 'bad origin');
    if (!tokenMatches(req.headers['x-webui-token'])) return deny(res, 403, 'bad token');
    if (!claudeRunning()) return deny(res, 409, 'claude has exited');

    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const text = typeof body.text === 'string' ? body.text : '';
    if (text.trim() === '') return deny(res, 400, 'empty');

    const message = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
    // claude の stdout には自分の発言が出てこないため、画面表示用に自分で流す。
    broadcast({ type: 'webui_user', text });
    claude.stdin.write(JSON.stringify(message) + '\n');
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'POST' && url.pathname === '/permission') {
    if (!ALLOWED_ORIGINS.has(req.headers.origin || '')) return deny(res, 403, 'bad origin');
    if (!tokenMatches(req.headers['x-webui-token'])) return deny(res, 403, 'bad token');

    let body;
    try {
      body = await readJsonBody(req, 64 * 1024);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const pending = pendingPermissions.get(body.id);
    if (!pending) return deny(res, 404, 'no such permission request');
    const decision = body.allow === true
      ? { behavior: 'allow', updatedInput: pending.input }
      : { behavior: 'deny', message: 'ユーザーがブラウザで拒否しました。' };
    answerPermission(body.id, decision);
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'POST' && url.pathname === '/interrupt') {
    if (!ALLOWED_ORIGINS.has(req.headers.origin || '')) return deny(res, 403, 'bad origin');
    if (!tokenMatches(req.headers['x-webui-token'])) return deny(res, 403, 'bad token');
    if (!claudeRunning()) return deny(res, 409, 'claude has exited');
    if (!turnActive) return deny(res, 409, 'not responding');

    // SIGINT だと claude ごと終了するため、Agent SDK と同じ stream-json の中断要求を送る（実機で確認済み）。
    broadcast({ type: 'webui_interrupt_requested' });
    claude.stdin.write(JSON.stringify({
      type: 'control_request',
      request_id: `interrupt-${crypto.randomUUID()}`,
      request: { subtype: 'interrupt' },
    }) + '\n');
    // 中断で claude 側の問い合わせは無効になるが、permission-mcp.js の待ちは残るため、こちらで閉じる。
    for (const id of [...pendingPermissions.keys()]) {
      answerPermission(id, { behavior: 'deny', message: 'ユーザーが中断しました。' }, 'cancelled');
    }
    res.writeHead(204);
    return res.end();
  }

  // permission-mcp.js からの問い合わせ。ブラウザの回答が届くまでレスポンスを保留する。
  if (req.method === 'POST' && url.pathname === '/internal/permission') {
    // ブラウザからの POST には必ず Origin が付く。付いていれば内部呼び出しではない。
    if (req.headers.origin !== undefined) return deny(res, 403, 'not internal');
    if (!tokenMatches(req.headers['x-webui-internal-token'], INTERNAL_TOKEN)) return deny(res, 403, 'bad token');

    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (e) {
      return deny(res, 400, 'bad body');
    }
    const id = crypto.randomUUID();
    const input = body.input && typeof body.input === 'object' ? body.input : {};
    const decided = new Promise((resolve) => pendingPermissions.set(id, { resolve, input }));
    broadcast({ type: 'webui_permission', id, tool_name: body.tool_name, tool_use_id: body.tool_use_id, input });
    // claude 側が中断・終了して問い合わせが消えたら、カードを閉じる。
    res.on('close', () => answerPermission(id, null));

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
  startClaude();
  console.log(`作業フォルダ: ${WORK_DIR}`);
  console.log(`開く URL:    http://localhost:${PORT}/?t=${TOKEN}`);
});

// 先に process.exit すると claude の終了を見届けられないため、終了を待ってから抜ける。
// 応答中などで止まらない場合に備え、5 秒で SIGKILL する。
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  if (!claudeRunning()) process.exit(0);
  claude.once('exit', () => process.exit(0));
  claude.stdin.end();
  claude.kill('SIGTERM');
  setTimeout(() => {
    claude.kill('SIGKILL');
    process.exit(0);
  }, 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
