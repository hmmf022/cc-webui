'use strict';

// claude から --permission-prompt-tool として呼ばれる stdio MCP サーバ。
// 許可の問い合わせを server.js に転送し、ブラウザの回答が届くまで待って返す。
// MCP SDK は入れない（サプライチェーン対策）。必要なのは initialize / tools/list / tools/call だけ。
const http = require('http');
const readline = require('readline');
const messages = require('./messages');

const PORT = Number(process.env.WEBUI_PORT);
const INTERNAL_TOKEN = process.env.WEBUI_INTERNAL_TOKEN || '';

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');

// fetch(undici) はレスポンスヘッダ待ちが既定 300 秒で打ち切られ、ブラウザで回答を
// 放置すると拒否扱いになるため使わない。http.request は既定でタイムアウトしない。
function askServer(args, onRequest) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(args);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: '/internal/permission',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${PORT}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-WebUI-Internal-Token': INTERNAL_TOKEN,
          'X-WebUI-Session-Id': process.env.WEBUI_SESSION_ID || '',
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`server responded ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('error', reject);
    onRequest(req);
    req.end(body);
  });
}

// claude が待ちきれずに取り消した問い合わせ（MCP の時間切れなど）。接続を切ると server.js 側がカードを閉じる。
const inFlight = new Map();

async function handleToolCall(msg) {
  const args = (msg.params && msg.params.arguments) || {};
  let decision;
  try {
    decision = await askServer(args, (req) => inFlight.set(msg.id, req));
  } catch (e) {
    decision = { behavior: 'deny', message: messages.msg(messages.serverLang(), 'claude.askFailed', { detail: e.message }) };
  }
  // 取り消し済みなら claude はもう待っていないので返さない。
  if (!inFlight.delete(msg.id)) return;
  send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(decision) }] } });
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    return;
  }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'webui', version: '0.1.0' },
      },
    });
  } else if (msg.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'approve',
            description: 'Ask the user in the Web UI whether to allow a tool call.',
            inputSchema: {
              type: 'object',
              properties: {
                tool_name: { type: 'string' },
                input: { type: 'object' },
                tool_use_id: { type: 'string' },
              },
              required: ['tool_name', 'input'],
            },
          },
        ],
      },
    });
  } else if (msg.method === 'tools/call') {
    handleToolCall(msg);
  } else if (msg.method === 'notifications/cancelled') {
    const id = msg.params && msg.params.requestId;
    const req = inFlight.get(id);
    if (req) {
      inFlight.delete(id);
      req.destroy();
    }
  } else if (msg.method === 'ping') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
  }
});
