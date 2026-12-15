'use strict';

// ターミナルの会話を ID で一覧に加える、会話を返答の位置で分岐する。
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

// ターミナルで作った会話の記録を、Claude Code と同じ場所に置く。
function writeTerminalTranscript({ id = crypto.randomUUID(), dirName, cwds, text = 'from terminal\nmore' }) {
  const file = path.join(server.dirs.config, 'projects', dirName, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = cwds.map((cwd, i) => JSON.stringify({
    type: 'user', uuid: crypto.randomUUID(), cwd, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    message: { role: 'user', content: i === 0 ? text : 'next' },
  }));
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return id;
}
const encode = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');

test('追加: ID の形・記録の有無を確かめる', async () => {
  const bad = await server.post('/api/sessions/add', { id: 'not-a-uuid' });
  assert.strictEqual(bad.status, 400);
  const missing = await server.post('/api/sessions/add', { id: crypto.randomUUID() });
  assert.strictEqual(missing.status, 404);
  const broken = await server.request('POST', '/api/sessions/add', { raw: '}' });
  assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
});

test('追加: フォルダが1つに決まれば加え、題名は最初の発言にする。発言で --resume する', async () => {
  const id = writeTerminalTranscript({ dirName: encode(server.dirs.work), cwds: [server.dirs.work] });
  const res = await server.post('/api/sessions/add', { id: `  ${id.toUpperCase()} ` });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.json, { id });
  const summary = await server.summary(id);
  assert.deepStrictEqual([summary.origin, summary.title, summary.cwd, summary.status], ['added', 'from terminal', server.dirs.work, 'stopped']);
  // 一覧にある会話をもう一度加えても、同じ ID を返す
  assert.deepStrictEqual((await server.post('/api/sessions/add', { id })).json, { id });

  const stream = await server.events(id);
  try {
    await stream.next((e) => e.type === 'webui_state');
    assert.strictEqual(stream.events.find((e) => e.type === 'webui_user').text, 'from terminal\nmore');
    const before = server.launches().length;
    await (await server.say(id, stream, 'continue')).done();
    const launch = server.launches()[before];
    assert.strictEqual(launch.argv[launch.argv.indexOf('--resume') + 1], id);
    assert.strictEqual(launch.cwd, server.dirs.work);
  } finally {
    stream.close();
  }
});

test('追加: フォルダが決まらなければ候補を返し、選んだフォルダで加える', async () => {
  // 英数字以外は '-' になるため、a-b と a_b は同じ保存場所になる。
  const a = path.join(server.dirs.tmp, 'a-b');
  const b = path.join(server.dirs.tmp, 'a_b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  const id = writeTerminalTranscript({ dirName: encode(a), cwds: [a, b] });
  const ask = await server.post('/api/sessions/add', { id });
  assert.strictEqual(ask.status, 200);
  assert.strictEqual(ask.json.needsFolder, true);
  assert.deepStrictEqual(ask.json.candidates.sort(), [a, b].sort());
  const relative = await server.post('/api/sessions/add', { id, cwd: 'a_b' });
  assert.strictEqual(relative.status, 400);
  const gone = await server.post('/api/sessions/add', { id, cwd: path.join(server.dirs.tmp, 'gone') });
  assert.strictEqual(gone.status, 400);
  assert.strictEqual(await server.summary(id), null);
  const res = await server.post('/api/sessions/add', { id, cwd: b });
  assert.deepStrictEqual(res.json, { id });
  assert.strictEqual((await server.summary(id)).cwd, b);
});

test('追加: 記録のフォルダが今は無ければ、候補なしで聞き返す', async () => {
  const gone = path.join(server.dirs.tmp, 'removed');
  const id = writeTerminalTranscript({ dirName: encode(gone), cwds: [gone] });
  const res = await server.post('/api/sessions/add', { id });
  assert.deepStrictEqual(res.json, { needsFolder: true, candidates: [] });
});

test('分岐: 分岐点を確かめる', async () => {
  const none = await server.post('/api/sessions/fork?s=00000000-0000-0000-0000-000000000000', { at: crypto.randomUUID() });
  assert.deepStrictEqual([none.status, none.text], [404, 'no such session']);
  const fresh = await server.createSession();
  const noConversation = await server.post(`/api/sessions/fork?s=${fresh}`, { at: crypto.randomUUID() });
  assert.deepStrictEqual([noConversation.status, noConversation.text], [400, 'bad fork point']);

  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    await (await server.say(id, stream, 'hello')).done();
    const broken = await server.request('POST', `/api/sessions/fork?s=${id}`, { raw: '{' });
    assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
    const notUuid = await server.post(`/api/sessions/fork?s=${id}`, { at: 'x' });
    assert.strictEqual(notUuid.status, 400);
    const userRecord = server.transcript(id).find((r) => r.type === 'user');
    const atUser = await server.post(`/api/sessions/fork?s=${id}`, { at: userRecord.uuid });
    assert.deepStrictEqual([atUser.status, atUser.text], [400, 'bad fork point']);
  } finally {
    stream.close();
  }
});

test('分岐: 返答の位置で新しい会話を作り、最初の発言で記録を写して始める', async () => {
  const id = await server.createSession({ model: 'opus' });
  const stream = await server.events(id);
  let forkStream;
  try {
    await (await server.say(id, stream, 'first question')).done();
    await (await server.say(id, stream, 'second question')).done();
    const at = server.transcript(id).find((r) => r.type === 'assistant').uuid;
    const before = server.launches().length;
    const res = await server.post(`/api/sessions/fork?s=${id}`, { at });
    assert.strictEqual(res.status, 200);
    const forkId = res.json.id;
    assert.notStrictEqual(forkId, id);
    assert.strictEqual(server.launches().length, before, '分岐しただけでは起こさない');
    const summary = await server.summary(forkId);
    assert.deepStrictEqual([summary.title, summary.cwd, summary.status], ['first question (fork)', server.dirs.work, 'stopped']);
    const meta = JSON.parse(fs.readFileSync(path.join(server.dirs.data, forkId, 'meta.json'), 'utf8'));
    assert.deepStrictEqual([meta.model, meta.forkFrom, meta.hasConversation], ['opus', { id, at }, false]);

    // 最初の発言の前は、元の会話を分岐点まで出す
    forkStream = await server.events(forkId);
    await forkStream.next((e) => e.type === 'webui_state');
    const shown = forkStream.events.filter((e) => e.type === 'webui_user').map((e) => e.text);
    assert.deepStrictEqual(shown, ['first question']);

    await (await server.say(forkId, forkStream, 'branch question')).done();
    const launch = server.launches()[before];
    const arg = (name) => launch.argv[launch.argv.indexOf(name) + 1];
    assert.deepStrictEqual(
      [arg('--session-id'), arg('--resume'), arg('--resume-session-at'), arg('--model')],
      [forkId, id, at, 'opus'],
    );
    assert.ok(launch.argv.includes('--fork-session'));
    const copied = server.transcript(forkId).filter((r) => r.type === 'user').map((r) => r.message.content);
    assert.deepStrictEqual(copied, ['first question', 'branch question']);
    await waitFor(async () => (await server.summary(forkId)).status === 'idle', { what: 'fork idle' });
  } finally {
    stream.close();
    if (forkStream) forkStream.close();
  }
});
