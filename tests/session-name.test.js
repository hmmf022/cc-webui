'use strict';

// 会話の名前（claude -n）。新しい会話には英字3文字＋数字3文字を付け、最初の起動でだけ渡す。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { startServer, waitFor } = require('./helpers/server');

let server;
test.before(async () => {
  server = await startServer();
});
test.after(() => server?.stop());

const nameArg = (launch) => (launch.argv.includes('-n') ? launch.argv[launch.argv.indexOf('-n') + 1] : null);
const meta = (id) => JSON.parse(fs.readFileSync(path.join(server.dirs.data, id, 'meta.json'), 'utf8'));
const namesIn = (id) => server.transcript(id).filter((r) => r.type === 'agent-name').map((r) => r.agentName);

async function restart(id, stream, text) {
  const from = stream.mark();
  await server.post('/api/sessions/stop', { id });
  await stream.next((e) => e.type === 'webui_exit', { from });
  const before = server.launches().length;
  await (await server.say(id, stream, text)).done();
  return server.launches()[before];
}

test('新しい会話には英字3文字＋数字3文字の名前を付け、最初の起動でだけ -n で渡す', async () => {
  const before = server.launches().length;
  const id = await server.createSession();
  const summary = await server.summary(id);
  assert.match(summary.name, /^[a-z]{3}\d{3}$/);
  const launch = await waitFor(() => server.launches()[before], { what: 'launch' });
  assert.strictEqual(nameArg(launch), summary.name);

  const stream = await server.events(id);
  try {
    const hello = await stream.next((e) => e.type === 'webui_hello');
    assert.strictEqual(hello.name, summary.name);
    await (await server.say(id, stream, 'first')).done();
    assert.deepStrictEqual(namesIn(id), [summary.name]);

    const again = await restart(id, stream, 'second');
    assert.strictEqual(nameArg(again), null, '会話記録ができた後は渡さない');
    assert.strictEqual((await server.summary(id)).name, summary.name);
  } finally {
    stream.close();
  }
});

test('新しい会話に入れた名前を付けて -n で渡す。空なら自動、重なりと制御文字は断る', async () => {
  const before = server.launches().length;
  const id = await server.createSession({ name: '  受注 SQL  ' });
  assert.strictEqual((await server.summary(id)).name, '受注 SQL', '前後の空白は落とす');
  const launch = await waitFor(() => server.launches().find((l, i) => i >= before && nameArg(l) === '受注 SQL'), { what: 'launch' });
  assert.ok(launch);

  const taken = await server.post('/api/sessions', { name: '受注 SQL' });
  assert.strictEqual(taken.status, 409);
  assert.match(taken.text, /受注 SQL/);
  assert.strictEqual((await server.post('/api/sessions', { name: 'a\nb' })).status, 400);
  assert.strictEqual((await server.post('/api/sessions', { name: 'x'.repeat(101) })).status, 400);
  assert.match((await server.summary(await server.createSession({ name: '   ' }))).name, /^[a-z]{3}\d{3}$/);
});

test('会話ごとに別の名前になる', async () => {
  const names = new Set();
  for (let i = 0; i < 5; i++) names.add((await server.summary(await server.createSession())).name);
  assert.strictEqual(names.size, 5);
});

test('分岐した会話には新しい名前を付け、最初の起動で渡す', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  let forkStream;
  try {
    await (await server.say(id, stream, 'hello')).done();
    const at = server.transcript(id).find((r) => r.type === 'assistant').uuid;
    const forkId = (await server.post(`/api/sessions/fork?s=${id}`, { at })).json.id;
    const sourceName = (await server.summary(id)).name;
    const forkName = (await server.summary(forkId)).name;
    assert.match(forkName, /^[a-z]{3}\d{3}$/);
    assert.notStrictEqual(forkName, sourceName);

    forkStream = await server.events(forkId);
    const before = server.launches().length;
    await (await server.say(forkId, forkStream, 'branch')).done();
    const launch = server.launches()[before];
    assert.ok(launch.argv.includes('--fork-session'));
    assert.strictEqual(nameArg(launch), forkName);
    assert.strictEqual((await server.summary(id)).name, sourceName, '元の会話の名前は変わらない');
  } finally {
    stream.close();
    if (forkStream) forkStream.close();
  }
});

test('入力欄の /rename で変えた名前を、画面と一覧に合わせる', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    await (await server.say(id, stream, 'hello')).done();
    const turn = await server.say(id, stream, '/rename my-review');
    await turn.done();
    const changed = stream.events.slice(turn.from).find((e) => e.type === 'system' && e.subtype === 'session_title_changed');
    assert.strictEqual(changed.title, 'my-review');
    assert.strictEqual((await server.summary(id)).name, 'my-review');
    assert.strictEqual(meta(id).name, 'my-review');

    // 起こし直しても -n で元の名前に戻さない
    const again = await restart(id, stream, 'after rename');
    assert.strictEqual(nameArg(again), null);
    assert.strictEqual((await server.summary(id)).name, 'my-review');
  } finally {
    stream.close();
  }
});

// ターミナルの会話の記録を置く。names は [種類, 名前] の並び。
function terminalTranscript(names) {
  const id = crypto.randomUUID();
  const file = server.transcriptPath(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = [{ type: 'user', uuid: crypto.randomUUID(), cwd: server.dirs.work, timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: 'from terminal' } }];
  for (const [type, name] of names) {
    lines.push(type === 'agent-name' ? { type, agentName: name, sessionId: id } : { type, customTitle: name, sessionId: id });
  }
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return id;
}

test('ターミナルから追加した会話は、記録にある名前を引き継ぎ、-n は付けない', async () => {
  const auto = terminalTranscript([['agent-name', 'old-auto'], ['custom-title', 'manual'], ['agent-name', 'fix-login-bug']]);
  const titled = terminalTranscript([['custom-title', 'only-title']]);
  const none = terminalTranscript([]);
  for (const id of [auto, titled, none]) assert.strictEqual((await server.post('/api/sessions/add', { id })).status, 200);
  assert.strictEqual((await server.summary(auto)).name, 'fix-login-bug', 'agent-name の最後の行');
  assert.strictEqual((await server.summary(titled)).name, 'only-title', 'agent-name が無ければ custom-title');
  assert.strictEqual((await server.summary(none)).name, '', 'どちらも無ければ名前なし');

  const stream = await server.events(auto);
  try {
    const before = server.launches().length;
    await (await server.say(auto, stream, 'continue')).done();
    assert.strictEqual(nameArg(server.launches()[before]), null);
  } finally {
    stream.close();
  }
});
