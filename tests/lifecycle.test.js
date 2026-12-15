'use strict';

// ダッシュボードの停止・ゴミ箱・戻す・完全に削除。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, waitFor } = require('./helpers/server');

let server;
test.before(async () => {
  server = await startServer();
});
test.after(() => server?.stop());

async function idleSession(text = 'hello') {
  const id = await server.createSession();
  const stream = await server.events(id);
  await (await server.say(id, stream, text)).done();
  return { id, stream };
}

for (const action of ['stop', 'trash', 'restore', 'delete']) {
  test(`${action}: 入力の検査（壊れた本文・ない会話）`, async () => {
    const broken = await server.request('POST', `/api/sessions/${action}`, { raw: 'x' });
    assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
    const none = await server.post(`/api/sessions/${action}`, { id: '00000000-0000-0000-0000-000000000000' });
    assert.deepStrictEqual([none.status, none.text], [404, 'no such session']);
    const noId = await server.post(`/api/sessions/${action}`, { id: 5 });
    assert.strictEqual(noId.status, 404);
    const noOrigin = await server.post(`/api/sessions/${action}`, {}, { headers: { Origin: null } });
    assert.strictEqual(noOrigin.status, 403);
  });
}

test('停止: 待機中の claude を止め、会話は残す', async () => {
  const { id, stream } = await idleSession();
  try {
    const from = stream.mark();
    const res = await server.post('/api/sessions/stop', { id });
    assert.strictEqual(res.status, 200);
    const exit = await stream.next((e) => e.type === 'webui_exit', { from });
    assert.deepStrictEqual([exit.intentional, exit.reason], [true, 'manual']);
    assert.strictEqual((await server.summary(id)).status, 'stopped');
    // 止まっている会話をもう一度止めても成功する
    assert.strictEqual((await server.post('/api/sessions/stop', { id })).status, 200);
  } finally {
    stream.close();
  }
});

test('停止: 応答中とバックグラウンド作業中は断る', async () => {
  const { id, stream } = await idleSession();
  try {
    const turn = await server.say(id, stream, 'wait:stop-busy');
    await stream.next((e) => e.type === 'system' && e.subtype === 'init', { from: turn.from });
    const responding = await server.post('/api/sessions/stop', { id });
    assert.strictEqual(responding.status, 409);
    assert.match(responding.text, /responding/);
    server.signal('stop-busy');
    await turn.done();
    await (await server.say(id, stream, 'bg:on')).done();
    const background = await server.post('/api/sessions/stop', { id });
    assert.strictEqual(background.status, 409);
    assert.match(background.text, /background/i);
    await (await server.say(id, stream, 'bg:off')).done();
    assert.strictEqual((await server.post('/api/sessions/stop', { id })).status, 200);
  } finally {
    stream.close();
  }
});

test('ゴミ箱: 応答中とバックグラウンド作業中は断り、移すと claude を止める。戻せる', async () => {
  const { id, stream } = await idleSession();
  try {
    const turn = await server.say(id, stream, 'wait:trash-busy');
    await stream.next((e) => e.type === 'system' && e.subtype === 'init', { from: turn.from });
    assert.strictEqual((await server.post('/api/sessions/trash', { id })).status, 409);
    server.signal('trash-busy');
    await turn.done();
    await (await server.say(id, stream, 'bg:on')).done();
    assert.strictEqual((await server.post('/api/sessions/trash', { id })).status, 409);
    await (await server.say(id, stream, 'bg:off')).done();

    const from = stream.mark();
    assert.strictEqual((await server.post('/api/sessions/trash', { id })).status, 200);
    const exit = await stream.next((e) => e.type === 'webui_exit', { from });
    assert.strictEqual(exit.reason, 'trash');
    let summary = await server.summary(id);
    assert.deepStrictEqual([summary.trashed, summary.status], [true, 'stopped']);

    assert.strictEqual((await server.post('/api/sessions/restore', { id })).status, 200);
    summary = await server.summary(id);
    assert.strictEqual(summary.trashed, false);
    const meta = JSON.parse(fs.readFileSync(path.join(server.dirs.data, id, 'meta.json'), 'utf8'));
    assert.strictEqual(meta.trashedAt, undefined);
  } finally {
    stream.close();
  }
});

test('完全に削除: ゴミ箱にない会話は断り、ゴミ箱の会話はこの画面の記録だけ消す', async () => {
  const { id, stream } = await idleSession();
  try {
    const notTrashed = await server.post('/api/sessions/delete', { id });
    assert.deepStrictEqual([notTrashed.status, notTrashed.text], [409, 'not in trash']);
    assert.strictEqual((await server.post('/api/sessions/trash', { id })).status, 200);
    assert.strictEqual((await server.post('/api/sessions/delete', { id })).status, 200);
    assert.strictEqual(await server.summary(id), null);
    await waitFor(() => stream.ended, { what: '開いている画面の通知が閉じる' });
    assert.ok(!fs.existsSync(path.join(server.dirs.data, id)));
    assert.ok(fs.existsSync(server.transcriptPath(id)), 'Claude Code の会話記録は残す');
    assert.strictEqual((await server.post(`/send?s=${id}`, { text: 'x' })).status, 404);
  } finally {
    stream.close();
  }
});

test('削除と発言が重なっても、消した会話の claude を起こし直さない', async () => {
  const { id, stream } = await idleSession('holdexit:exit-gate');
  try {
    const before = server.launches().length;
    // 1. ゴミ箱に移す。claude は合図があるまで終わらないので、止めている途中のままになる。
    const trash = server.post('/api/sessions/trash', { id });
    await waitFor(async () => JSON.parse(fs.readFileSync(path.join(server.dirs.data, id, 'meta.json'), 'utf8')).trashedAt, { what: 'trashedAt' });
    // 2. 発言はヘッダだけ送る。サーバは会話を見つけ、本文を待つ。
    const send = server.holdPost(`/send?s=${id}`, { text: 'late message' });
    // 別の接続で 1 往復して、先に送ったヘッダをサーバが読む番を回す。
    assert.strictEqual((await server.get('/auth-check', { headers: { 'X-WebUI-Token': server.token } })).status, 204);
    // 3. 完全に削除する。一覧から外れたことを確かめてから、発言の本文を送る。発言は claude が終わるのを待つ。
    const del = server.post('/api/sessions/delete', { id });
    await waitFor(async () => (await server.summary(id)) === null, { what: '一覧から外れる' });
    send.finish();
    // 別の接続で 1 往復して、先に送った本文をサーバが読む番を回す。ここで応答がまだなければ、発言は claude の終わりを待っている。
    assert.strictEqual((await server.get('/auth-check', { headers: { 'X-WebUI-Token': server.token } })).status, 204);
    assert.strictEqual(send.settled(), false, '発言は claude の終わりを待っている');
    // 4. claude を終わらせる。
    server.signal('exit-gate');
    const [t, s, d] = await Promise.all([trash, send.response, del]);
    assert.strictEqual(t.status, 200);
    assert.strictEqual(d.status, 200);
    assert.deepStrictEqual([s.status, s.text], [404, 'no such session']);
    // 発言の応答は、起こし直すかを決めた後に返る。返った時点で起動記録が増えていなければ、起こし直していない。
    assert.strictEqual(server.launches().length, before, '起こし直していない');
    assert.ok(!fs.existsSync(path.join(server.dirs.data, id)), '消した記録が書き戻されていない');
    assert.ok(!server.transcript(id).some((r) => r.type === 'user' && r.message.content === 'late message'));
  } finally {
    stream.close();
  }
});
