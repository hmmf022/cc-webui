'use strict';

// 会話のモデルと effort の選び直し。保存だけして、次の発言で claude を起こし直す。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./helpers/server');

let server;
test.before(async () => {
  server = await startServer();
});
test.after(() => server?.stop());

const argOf = (launch, name) => (launch.argv.includes(name) ? launch.argv[launch.argv.indexOf(name) + 1] : undefined);

test('入力の検査（ない会話・壊れた本文・一覧にないモデル）', async () => {
  const none = await server.post('/api/model-settings?s=00000000-0000-0000-0000-000000000000', { model: 'opus' });
  assert.strictEqual(none.status, 404);
  const id = await server.createSession();
  const broken = await server.request('POST', `/api/model-settings?s=${id}`, { raw: 'x' });
  assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
  const bad = await server.post(`/api/model-settings?s=${id}`, { model: 'gpt' });
  assert.deepStrictEqual([bad.status, bad.text], [400, 'bad model or effort']);
});

test('待機中なら受け付けて画面に知らせ、次の発言で選んだモデルで起こし直す', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    await (await server.say(id, stream, 'first')).done();
    const from = stream.mark();
    const res = await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' });
    assert.strictEqual(res.status, 204);
    const notice = await stream.next((e) => e.type === 'webui_model_settings', { from });
    assert.deepStrictEqual([notice.model, notice.effort], ['haiku', '']);
    const meta = JSON.parse(fs.readFileSync(path.join(server.dirs.data, id, 'meta.json'), 'utf8'));
    assert.strictEqual(meta.model, 'haiku');

    const before = server.launches().length;
    const turn = await server.say(id, stream, 'second');
    await turn.done();
    const switched = stream.events.slice(turn.from).find((e) => e.type === 'webui_model_switched');
    assert.deepStrictEqual([switched.model, switched.name], ['haiku', 'Fake Haiku']);
    const exit = stream.events.slice(turn.from).find((e) => e.type === 'webui_exit');
    assert.strictEqual(exit.reason, 'settings');
    const launches = server.launches().slice(before);
    assert.strictEqual(launches.length, 1);
    assert.strictEqual(argOf(launches[0], '--model'), 'haiku');
    assert.strictEqual(argOf(launches[0], '--resume'), id);
  } finally {
    stream.close();
  }
});

test('動いているものと同じ設定に戻したら、起こし直さない', async () => {
  const id = await server.createSession({ model: 'opus' });
  const stream = await server.events(id);
  try {
    await (await server.say(id, stream, 'first')).done();
    assert.strictEqual((await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' })).status, 204);
    assert.strictEqual((await server.post(`/api/model-settings?s=${id}`, { model: 'opus' })).status, 204);
    const before = server.launches().length;
    const turn = await server.say(id, stream, 'second');
    await turn.done();
    assert.strictEqual(server.launches().length, before);
    assert.ok(!stream.events.slice(turn.from).some((e) => e.type === 'webui_model_switched'));
  } finally {
    stream.close();
  }
});

test('応答中・許可待ち・バックグラウンド作業中は断る', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    const responding = await server.say(id, stream, 'wait:settings-busy');
    await stream.next((e) => e.type === 'system' && e.subtype === 'init', { from: responding.from });
    assert.strictEqual((await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' })).status, 409);
    server.signal('settings-busy');
    await responding.done();

    const asking = await server.say(id, stream, 'ask:Bash');
    const card = await stream.next((e) => e.type === 'webui_permission', { from: asking.from });
    // 返事の途中なので turnActive でも断られる。許可待ちだけの状態は作れないため、ここでは 409 であることだけ見る。
    assert.strictEqual((await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' })).status, 409);
    await server.post(`/permission?s=${id}`, { id: card.id, allow: true });
    await asking.done();

    await (await server.say(id, stream, 'bg:on')).done();
    const busy = await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' });
    assert.strictEqual(busy.status, 409);
    await (await server.say(id, stream, 'bg:off')).done();
    assert.strictEqual((await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' })).status, 204);
  } finally {
    stream.close();
  }
});

test('受け付けた後に作業が始まったら、切り替えを次の発言に持ち越す', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    const first = await server.say(id, stream, 'bgwhen:late-bg');
    await first.done();
    assert.strictEqual((await server.post(`/api/model-settings?s=${id}`, { model: 'haiku' })).status, 204);
    server.signal('late-bg');
    await stream.next((e) => e.type === 'system' && e.subtype === 'background_tasks_changed' && e.tasks.length === 1, { from: first.from });

    const before = server.launches().length;
    const busyTurn = await server.say(id, stream, 'bg:off');
    await busyTurn.done();
    assert.strictEqual(server.launches().length, before, '作業中は起こし直さない');
    assert.ok(!stream.events.slice(busyTurn.from).some((e) => e.type === 'webui_model_switched'));

    const next = await server.say(id, stream, 'now');
    await next.done();
    const launches = server.launches().slice(before);
    assert.strictEqual(launches.length, 1);
    assert.strictEqual(argOf(launches[0], '--model'), 'haiku');
    assert.ok(stream.events.slice(next.from).some((e) => e.type === 'webui_model_switched'));
  } finally {
    stream.close();
  }
});
