'use strict';

// テスト用に server.js を起こす。HOME・データフォルダ・会話記録の置き場所を一時フォルダに向け、
// PATH の先頭に偽の claude（tests/fake-bin）を置く。本物の会話記録や、動いている cc-webui には触れない。
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FAKE_BIN = path.join(__dirname, '..', 'fake-bin');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(check, { timeout = 5000, interval = 20, what = 'condition' } = {}) {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

const readLines = (file) => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  : []);

// 会話の画面の通知（/events）とダッシュボードの通知（/dashboard-events）を受け、届いたものを順に貯める。
function openStream(port, pathWithQuery, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathWithQuery, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      const stream = { status: res.statusCode, events: [], ended: false, close: () => req.destroy() };
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (block.startsWith('data: ')) stream.events.push(JSON.parse(block.slice(6)));
        }
      });
      res.on('error', () => {});
      res.on('end', () => { stream.ended = true; });
      // pred に合う通知を、from 番目以降から待つ。
      stream.next = (pred, opts = {}) => waitFor(() => stream.events.slice(opts.from || 0).find(pred), { what: opts.what || 'event', timeout: opts.timeout });
      stream.mark = () => stream.events.length;
      resolve(stream);
    });
    req.on('error', reject);
  });
}

async function startServer({ env: extraEnv = {}, gitRepo = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccw-test-'));
  const dirs = {
    tmp,
    home: path.join(tmp, 'home'),
    data: path.join(tmp, 'data'),
    config: path.join(tmp, 'config'),
    work: path.join(tmp, 'work'),
  };
  for (const d of [dirs.home, dirs.data, dirs.config, dirs.work]) fs.mkdirSync(d, { recursive: true });
  const claudeLog = path.join(tmp, 'claude-log.jsonl');
  const openLog = path.join(tmp, 'open-log.txt');
  const signalDir = path.join(tmp, 'signals');
  fs.mkdirSync(signalDir);
  const env = {
    PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`,
    HOME: dirs.home,
    WEBUI_DATA_DIR: dirs.data,
    CLAUDE_CONFIG_DIR: dirs.config,
    WEBUI_OPEN_FOLDER: '0',
    LANG: 'en_US.UTF-8',
    FAKE_CLAUDE_LOG: claudeLog,
    FAKE_OPEN_LOG: openLog,
    FAKE_SIGNAL_DIR: signalDir,
    ...extraEnv,
  };
  // 空きポートを調べてから待ち受けるまでの間に、並行して動く別のテストファイルが同じポートを取ることがある。
  // そのときは別のポートで起こし直す。
  let port;
  let proc;
  let output = '';
  let token;
  for (let attempt = 0; !token; attempt++) {
    port = await freePort();
    output = '';
    proc = spawn(process.execPath, [path.join(ROOT, 'server.js'), dirs.work, '--port', String(port)], {
      cwd: dirs.work, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', (c) => { output += c; });
    proc.stderr.on('data', (c) => { output += c; });
    const started = proc;
    try {
      token = await waitFor(() => {
        if (started.exitCode !== null) {
          if (/EADDRINUSE/.test(output) && attempt < 5) return 'retry';
          throw new Error(`server exited: ${output}`);
        }
        const m = /\?t=([0-9a-f]{48})/.exec(output);
        return m && m[1];
      }, { what: 'server start' });
    } catch (e) {
      started.kill();
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    if (token === 'retry') token = null;
  }

  const origin = `http://localhost:${port}`;

  // ブラウザと同じ形のリクエスト。POST には Origin と合言葉を付ける（外したいときは headers で上書きする）。
  function request(method, pathWithQuery, { body, headers = {}, raw } = {}) {
    const payload = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    const base = { Host: `localhost:${port}`, 'Accept-Language': 'en-US' };
    if (method === 'POST') Object.assign(base, { Origin: origin, 'X-WebUI-Token': token, 'Content-Type': 'application/json' });
    const all = { ...base, ...headers };
    for (const k of Object.keys(all)) if (all[k] === null) delete all[k];
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: pathWithQuery, headers: all }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (e) {
            // JSON でない応答
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  const server = {
    port,
    token,
    dirs,
    output: () => output,
    request,
    get: (p, opts) => request('GET', p, opts),
    post: (p, body, opts = {}) => request('POST', p, { ...opts, body }),
    // ヘッダだけ先に送り、本文は finish() で送る POST。サーバが会話を探した後、本文を待つところで止めておける。
    holdPost(p, body) {
      const payload = JSON.stringify(body);
      let req;
      const response = new Promise((resolve, reject) => {
        req = http.request({
          host: '127.0.0.1', port, method: 'POST', path: p,
          headers: { Host: `localhost:${port}`, Origin: origin, 'X-WebUI-Token': token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.flushHeaders();
      });
      let settled = false;
      response.then(() => { settled = true; }, () => { settled = true; });
      return { response, finish: () => req.end(payload), settled: () => settled };
    },
    events: (id) => openStream(port, `/events?s=${id}&t=${token}`, { 'Accept-Language': 'en-US' }),
    dashboard: () => openStream(port, `/dashboard-events?t=${token}`),
    // 偽の claude の起動記録（起動のたびに 1 行）。
    launches: () => readLines(claudeLog).filter((l) => !l.argv.includes('--no-session-persistence')),
    // 偽の claude の wait:<名前>・bgwhen:<名前> を進める。
    signal: (name) => fs.writeFileSync(path.join(signalDir, name), ''),
    openLog: () => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : ''),
    transcriptPath: (id, cwd = dirs.work) => path.join(dirs.config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`),
    transcript: (id, cwd) => readLines(server.transcriptPath(id, cwd)),
    // 一覧の 1 件。ダッシュボードの通知を開いて、今の一覧を読む。
    async summary(id) {
      const dash = await server.dashboard();
      const ev = await dash.next((e) => e.type === 'sessions');
      dash.close();
      return ev.sessions.find((s) => s.id === id) || null;
    },
    async createSession(body = {}) {
      const res = await server.post('/api/sessions', body);
      if (res.status !== 200) throw new Error(`create failed: ${res.status} ${res.text}`);
      return res.json.id;
    },
    // 発言を送る。返す done() で、その発言の返事の終わり（result）を待てる。
    async say(id, stream, text) {
      const from = stream.mark();
      const res = await server.post(`/send?s=${id}`, { text });
      if (res.status !== 204) throw new Error(`send failed: ${res.status} ${res.text}`);
      return { from, done: () => stream.next((e) => e.type === 'result', { from, what: `result of "${text}"` }) };
    },
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((r) => proc.once('exit', r));
        proc.kill('SIGTERM');
        await exited;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };

  // ここから先で失敗したときも、起こしたサーバと一時フォルダを片付けてから失敗を返す。
  // 片付けないと、動き続けるサーバの出力を受ける管が残り、テストの実行が終わらない。
  try {
    if (gitRepo) {
      const { execFileSync } = require('child_process');
      const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dirs.work, env: { ...process.env, HOME: dirs.home } });
      git('init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(dirs.work, 'a.txt'), 'one\n');
      git('add', 'a.txt');
      git('commit', '-q', '-m', 'first');
      server.git = git;
    }

    // 起動時の、モデルの一覧の問い合わせが返るまで待つ。
    await waitFor(async () => {
      const dash = await server.dashboard();
      const ev = await dash.next((e) => e.type === 'models');
      dash.close();
      return ev.models.length > 0;
    }, { what: 'model choices' });
  } catch (e) {
    await server.stop();
    throw e;
  }
  return server;
}

module.exports = { startServer, waitFor, readLines };
