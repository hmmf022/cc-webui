'use strict';

// 許可の問い合わせ（permission-mcp.js → Unix ソケット → 画面）と、画面からの答え。
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const { startServer } = require('./helpers/server');

let server;
test.before(async () => {
  server = await startServer();
});
test.after(() => server?.stop());

// 問い合わせが画面に出るまで進めて、カードの通知を返す。
async function askedSession(tool) {
  const id = await server.createSession();
  const stream = await server.events(id);
  const turn = await server.say(id, stream, `ask:${tool}`);
  const card = await stream.next((e) => e.type === 'webui_permission', { from: turn.from });
  return { id, stream, turn, card };
}

const replyText = (stream, from) => stream.events.slice(from).filter((e) => e.type === 'assistant')
  .flatMap((e) => e.message.content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

test('許可すると、道具の入力をそのまま返す', async () => {
  const { id, stream, turn, card } = await askedSession('Bash');
  try {
    assert.strictEqual(card.tool_name, 'Bash');
    assert.deepStrictEqual(card.input, { command: 'echo hi' });
    assert.strictEqual((await server.summary(id)).status, 'permission');
    const res = await server.post(`/permission?s=${id}`, { id: card.id, allow: true });
    assert.strictEqual(res.status, 204);
    const answered = await stream.next((e) => e.type === 'webui_permission_answered', { from: turn.from });
    assert.strictEqual(answered.decision, 'allow');
    await turn.done();
    assert.match(replyText(stream, turn.from), /decision: allow \{"command":"echo hi"\}/);
    // 答えた問い合わせにもう一度は答えられない
    const again = await server.post(`/permission?s=${id}`, { id: card.id, allow: true });
    assert.deepStrictEqual([again.status, again.text], [404, 'no such permission request']);
  } finally {
    stream.close();
  }
});

test('拒否すると、拒否の文を返す', async () => {
  const { id, stream, turn, card } = await askedSession('Bash');
  try {
    assert.strictEqual((await server.post(`/permission?s=${id}`, { id: card.id, allow: false })).status, 204);
    await turn.done();
    assert.match(replyText(stream, turn.from), /decision: deny /);
    const answered = stream.events.find((e) => e.type === 'webui_permission_answered');
    assert.strictEqual(answered.decision, 'deny');
  } finally {
    stream.close();
  }
});

test('質問は全問の答えが要り、答えを入力に足して返す', async () => {
  const { id, stream, turn, card } = await askedSession('AskUserQuestion');
  try {
    assert.strictEqual((await server.summary(id)).status, 'question');
    const partial = await server.post(`/permission?s=${id}`, { id: card.id, allow: true, answers: { Other: 'A' } });
    assert.deepStrictEqual([partial.status, partial.text], [400, 'bad answers']);
    const res = await server.post(`/permission?s=${id}`, { id: card.id, allow: true, answers: { 'Pick one': ' B ' } });
    assert.strictEqual(res.status, 204);
    await turn.done();
    assert.match(replyText(stream, turn.from), /"answers":\{"Pick one":"B"\}/);
    const answered = stream.events.find((e) => e.type === 'webui_permission_answered');
    assert.deepStrictEqual(answered.answers, { 'Pick one': 'B' });
  } finally {
    stream.close();
  }
});

test('質問を飛ばすと拒否で返す', async () => {
  const { id, stream, turn, card } = await askedSession('AskUserQuestion');
  try {
    assert.strictEqual((await server.post(`/permission?s=${id}`, { id: card.id, allow: false })).status, 204);
    await turn.done();
    assert.match(replyText(stream, turn.from), /decision: deny /);
  } finally {
    stream.close();
  }
});

test('計画の差し戻しは、直してほしい点を拒否の理由に入れる', async () => {
  const { id, stream, turn, card } = await askedSession('ExitPlanMode');
  try {
    const res = await server.post(`/permission?s=${id}`, { id: card.id, allow: false, feedback: '  add tests  ' });
    assert.strictEqual(res.status, 204);
    await turn.done();
    assert.match(replyText(stream, turn.from), /decision: deny .*add tests/s);
    const answered = stream.events.find((e) => e.type === 'webui_permission_answered');
    assert.deepStrictEqual([answered.decision, answered.feedback], ['deny', 'add tests']);
  } finally {
    stream.close();
  }
});

test('中断すると、待っている問い合わせを閉じる', async () => {
  const { id, stream, turn } = await askedSession('Bash');
  try {
    assert.strictEqual((await server.post(`/interrupt?s=${id}`, {})).status, 204);
    const answered = await stream.next((e) => e.type === 'webui_permission_answered', { from: turn.from });
    assert.strictEqual(answered.decision, 'cancelled');
    await turn.done();
    assert.strictEqual((await server.summary(id)).status, 'idle');
  } finally {
    stream.close();
  }
});

test('答えの検査（壊れた本文・ない会話）', async () => {
  const { id, stream, turn, card } = await askedSession('Bash');
  try {
    const broken = await server.request('POST', `/permission?s=${id}`, { raw: '{' });
    assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
    const none = await server.post('/permission?s=00000000-0000-0000-0000-000000000000', { id: card.id, allow: true });
    assert.strictEqual(none.status, 404);
    await server.post(`/permission?s=${id}`, { id: card.id, allow: true });
    await turn.done();
  } finally {
    stream.close();
  }
});

test('内部のソケットは、知らない会話と場所を断る', async () => {
  const socketPath = path.join(server.dirs.data, `internal-${server.port}.sock`);
  const call = (p, sessionId) => new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: p, method: 'POST', headers: { Host: 'localhost', 'X-WebUI-Session-Id': sessionId } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end('{}');
  });
  assert.strictEqual(await call('/other', ''), 404);
  assert.strictEqual(await call('/internal/permission', '00000000-0000-0000-0000-000000000000'), 404);
});
