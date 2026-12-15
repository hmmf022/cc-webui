'use strict';

// 会話を作る・発言する・通知を受ける・中断する。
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

test('POST は Origin と合言葉がないと断る', async () => {
  const noOrigin = await server.post('/api/sessions', {}, { headers: { Origin: null } });
  assert.deepStrictEqual([noOrigin.status, noOrigin.text], [403, 'bad origin']);
  const otherPort = await server.post('/api/sessions', {}, { headers: { Origin: 'http://localhost:1' } });
  assert.deepStrictEqual([otherPort.status, otherPort.text], [403, 'bad origin']);
  const noToken = await server.post('/api/sessions', {}, { headers: { 'X-WebUI-Token': null } });
  assert.deepStrictEqual([noToken.status, noToken.text], [403, 'bad token']);
});

test('会話を作るときの入力の検査', async () => {
  const bad = await server.request('POST', '/api/sessions', { raw: '{broken' });
  assert.deepStrictEqual([bad.status, bad.text], [400, 'bad body']);
  const arr = await server.request('POST', '/api/sessions', { raw: '[]' });
  assert.strictEqual(arr.status, 400);
  const relative = await server.post('/api/sessions', { cwd: 'relative/dir' });
  assert.strictEqual(relative.status, 400);
  const missing = await server.post('/api/sessions', { cwd: path.join(server.dirs.tmp, 'nope') });
  assert.strictEqual(missing.status, 400);
  assert.match(missing.text, /nope/);
  const badModel = await server.post('/api/sessions', { model: 'gpt' });
  assert.deepStrictEqual([badModel.status, badModel.text], [400, 'bad model or effort']);
  const badEffort = await server.post('/api/sessions', { model: 'haiku', effort: 'high' });
  assert.strictEqual(badEffort.status, 400);
  const badDefaultEffort = await server.post('/api/sessions', { effort: 'max' });
  assert.strictEqual(badDefaultEffort.status, 400);
});

test('会話を作ると claude を --session-id で起こし、選んだモデルと effort を付ける', async () => {
  const before = server.launches().length;
  const id = await server.createSession({ model: 'opus', effort: 'max' });
  const launch = await waitFor(() => server.launches()[before], { what: 'launch' });
  assert.strictEqual(launch.cwd, server.dirs.work);
  const arg = (name) => launch.argv[launch.argv.indexOf(name) + 1];
  assert.strictEqual(arg('--session-id'), id);
  assert.strictEqual(arg('--model'), 'opus');
  assert.strictEqual(arg('--effort'), 'max');
  assert.ok(!launch.argv.includes('--resume'));
  const summary = await server.summary(id);
  assert.strictEqual(summary.origin, 'webui');
  assert.strictEqual(summary.status, 'idle');
});

test('作業フォルダを指定して会話を作れる', async () => {
  const dir = path.join(server.dirs.tmp, 'other');
  fs.mkdirSync(dir);
  const id = await server.createSession({ cwd: `${dir}/` });
  const summary = await server.summary(id);
  assert.strictEqual(summary.cwd, dir);
});

test('発言すると返事が流れ、題名と会話記録ができる', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    const hello = await stream.next((e) => e.type === 'webui_hello');
    assert.strictEqual(hello.id, id);
    assert.strictEqual(hello.canFork, false);
    assert.match(hello.fileToken, /^[0-9a-f]{48}$/);
    // 通知を開く前に claude が一覧を返していれば hello に入っており、後なら webui_commands で届く。
    const commands = hello.commands.length > 0
      ? hello.commands
      : (await stream.next((e) => e.type === 'webui_commands')).commands;
    // /clear は補完に出さない
    assert.deepStrictEqual(commands.map((c) => c.name), ['review']);

    const turn = await server.say(id, stream, 'hello there\nsecond line');
    const result = await turn.done();
    const after = stream.events.slice(turn.from);
    assert.deepStrictEqual(after.find((e) => e.type === 'webui_user').text, 'hello there\nsecond line');
    assert.ok(after.some((e) => e.type === 'system' && e.subtype === 'init'));
    const reply = after.find((e) => e.type === 'assistant');
    assert.strictEqual(reply.message.content[0].text, 'echo: hello there\nsecond line');
    assert.strictEqual(result.webui_context_window, 200000);

    const summary = await server.summary(id);
    assert.strictEqual(summary.title, 'hello there');
    assert.strictEqual(summary.status, 'idle');
    assert.ok(server.transcript(id).some((r) => r.type === 'assistant'));
    const meta = JSON.parse(fs.readFileSync(path.join(server.dirs.data, id, 'meta.json'), 'utf8'));
    assert.strictEqual(meta.hasConversation, true);
    assert.strictEqual(meta.contextWindow, 200000);
    assert.strictEqual(meta.seenDefaults.model, 'fake-opus-1');
  } finally {
    stream.close();
  }
});

test('発言の検査（空・/clear・/help・壊れた本文・ない会話）', async () => {
  const id = await server.createSession();
  const empty = await server.post(`/send?s=${id}`, { text: '   ' });
  assert.deepStrictEqual([empty.status, empty.text], [400, 'empty']);
  for (const text of ['/clear', '/reset now', '/new']) {
    assert.strictEqual((await server.post(`/send?s=${id}`, { text })).status, 400, text);
  }
  const help = await server.post(`/send?s=${id}`, { text: '/help' });
  assert.strictEqual(help.status, 400);
  assert.match(help.text, /\/help/);
  const broken = await server.request('POST', `/send?s=${id}`, { raw: 'nope' });
  assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
  const badFiles = await server.post(`/send?s=${id}`, { text: 'x', attachments: 'no' });
  assert.strictEqual(badFiles.status, 400);
  const unknown = await server.post('/send?s=00000000-0000-0000-0000-000000000000', { text: 'x' });
  assert.deepStrictEqual([unknown.status, unknown.text], [404, 'no such session']);
});

test('添付は作業フォルダに保存し、パスを添えて渡す', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    const from = stream.mark();
    const res = await server.post(`/send?s=${id}`, { text: '', attachments: [{ name: 'note.txt', data: Buffer.from('memo').toString('base64') }] });
    assert.strictEqual(res.status, 204);
    const user = await stream.next((e) => e.type === 'webui_user', { from });
    assert.strictEqual(user.attachments.length, 1);
    assert.match(user.attachments[0].path, /^\.cc-webui\/uploads\/\d{8}-\d{6}-note\.txt$/);
    assert.strictEqual(fs.readFileSync(path.join(server.dirs.work, user.attachments[0].path), 'utf8'), 'memo');
    await stream.next((e) => e.type === 'result', { from });
    assert.strictEqual((await server.summary(id)).title, 'note.txt');
  } finally {
    stream.close();
  }
});

test('止まっている会話は、発言で --resume して起こす', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    await (await server.say(id, stream, 'first')).done();
    const stop = await server.post('/api/sessions/stop', { id });
    assert.strictEqual(stop.status, 200);
    await stream.next((e) => e.type === 'webui_exit');
    const before = server.launches().length;
    await (await server.say(id, stream, 'again')).done();
    const launch = server.launches()[before];
    assert.strictEqual(launch.argv[launch.argv.indexOf('--resume') + 1], id);
    assert.ok(!launch.argv.includes('--session-id'));
  } finally {
    stream.close();
  }
});

test('/events は合言葉と会話を確かめ、開き直すと前の発言を送り直す', async () => {
  assert.strictEqual((await server.get('/events?s=x&t=wrong')).status, 403);
  const none = await server.get(`/events?s=00000000-0000-0000-0000-000000000000&t=${server.token}`);
  assert.deepStrictEqual([none.status, none.text], [404, 'no such session']);

  const id = await server.createSession();
  const first = await server.events(id);
  await (await server.say(id, first, 'remember me')).done();
  first.close();
  const second = await server.events(id);
  try {
    await second.next((e) => e.type === 'webui_state');
    const user = second.events.find((e) => e.type === 'webui_user');
    assert.strictEqual(user.text, 'remember me');
    const state = second.events.find((e) => e.type === 'webui_state');
    assert.deepStrictEqual([state.responding, state.running], [false, true]);
    assert.strictEqual(second.events.find((e) => e.type === 'webui_hello').canFork, true);
  } finally {
    second.close();
  }
});

test('中断は応答中だけ受け付け、claude に中断要求を送る', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  try {
    await stream.next((e) => e.type === 'webui_hello');
    const idle = await server.post(`/interrupt?s=${id}`, {});
    assert.deepStrictEqual([idle.status, idle.text], [409, 'not responding']);
    // 合図は出さない。中断で抜ける。
    const turn = await server.say(id, stream, 'wait:never');
    await stream.next((e) => e.type === 'system' && e.subtype === 'init', { from: turn.from });
    assert.strictEqual((await server.summary(id)).status, 'responding');
    const res = await server.post(`/interrupt?s=${id}`, {});
    assert.strictEqual(res.status, 204);
    await stream.next((e) => e.type === 'webui_interrupt_requested', { from: turn.from });
    const result = await turn.done();
    assert.strictEqual(result.subtype, 'error_during_execution');

    await server.post('/api/sessions/stop', { id });
    await stream.next((e) => e.type === 'webui_exit');
    const stopped = await server.post(`/interrupt?s=${id}`, {});
    assert.deepStrictEqual([stopped.status, stopped.text], [409, 'claude is not running']);
  } finally {
    stream.close();
  }
});

test('使用量の通知はダッシュボードに届く', async () => {
  const id = await server.createSession();
  const stream = await server.events(id);
  const dash = await server.dashboard();
  try {
    await (await server.say(id, stream, 'ratelimit')).done();
    const limits = await dash.next((e) => e.type === 'limits' && e.live);
    assert.strictEqual(limits.limits.fiveHour.utilization, 0.25);
  } finally {
    stream.close();
    dash.close();
  }
});

test('応答の途中に読まれた発言（attachment の行）も、読み直しで送った位置に出す', async () => {
  const id = crypto.randomUUID();
  const file = server.transcriptPath(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const at = (sec) => `2026-01-01T00:00:${String(sec).padStart(2, '0')}.000Z`;
  const line = (timestamp, fields) => ({ cwd: server.dirs.work, sessionId: id, isSidechain: false, uuid: crypto.randomUUID(), timestamp, ...fields });
  const queued = (timestamp, prompt) => line(timestamp, { type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt' } });
  // 実物と同じく、attachment の行は claude が読んだ位置（道具の結果の後）に、送った時刻付きで書かれる。
  const lines = [
    line(at(0), { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'run sleep' }] } }),
    line(at(1), { type: 'assistant', message: { role: 'assistant', model: 'fake-opus-1', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 8' } }] } }),
    line(at(9), { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '' }] } }),
    queued(at(3), [{ type: 'text', text: 'also BANANA' }, { type: 'text', text: 'second line' }]),
    queued(at(4), 'string form'),
    line(at(10), { type: 'assistant', message: { role: 'assistant', model: 'fake-opus-1', content: [{ type: 'text', text: 'APPLE\nBANANA' }] } }),
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  assert.strictEqual((await server.post('/api/sessions/add', { id })).status, 200);

  const stream = await server.events(id);
  try {
    await stream.next((e) => e.type === 'webui_state');
    const shown = stream.events.filter((e) => ['webui_user', 'assistant', 'user'].includes(e.type))
      .map((e) => (e.type === 'webui_user' ? `say:${e.text}` : e.type === 'user' ? 'tool_result' : e.message.content[0].type));
    assert.deepStrictEqual(shown, ['say:run sleep', 'tool_use', 'say:also BANANA\nsecond line', 'say:string form', 'tool_result', 'text']);
  } finally {
    stream.close();
  }
});
