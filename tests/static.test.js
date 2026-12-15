'use strict';

// 画面のファイル配信と、どの API にも先立つ検査（Host・合言葉）。
const test = require('node:test');
const assert = require('node:assert');
const { startServer } = require('./helpers/server');

let server;
test.before(async () => {
  server = await startServer();
});
test.after(() => server?.stop());

test('画面のファイルは CSP 付きで返す', async () => {
  for (const p of ['/', '/chat', '/app.js', '/style.css', '/diff', '/favicon.svg']) {
    const res = await server.get(p);
    assert.strictEqual(res.status, 200, p);
    assert.match(res.headers['content-security-policy'], /default-src 'none'/, p);
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff', p);
  }
  const html = await server.get('/');
  assert.match(html.headers['content-type'], /^text\/html/);
});

test('favicon.ico は中身なしで返す', async () => {
  const res = await server.get('/favicon.ico');
  assert.strictEqual(res.status, 204);
});

test('知らない Host は断る', async () => {
  const res = await server.get('/', { headers: { Host: 'evil.example:1234' } });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.text, 'bad host');
});

test('ない場所は 404', async () => {
  assert.strictEqual((await server.get('/nothing')).status, 404);
  // 画面のファイルも GET 以外では返さない
  assert.strictEqual((await server.post('/app.js', {})).status, 404);
});

test('auth-check は合言葉が合えば 204、違えば 403', async () => {
  assert.strictEqual((await server.get('/auth-check', { headers: { 'X-WebUI-Token': server.token } })).status, 204);
  assert.strictEqual((await server.get('/auth-check', { headers: { 'X-WebUI-Token': 'x'.repeat(48) } })).status, 403);
  assert.strictEqual((await server.get('/auth-check')).status, 403);
});

test('dashboard-events は合言葉がないと断り、あれば設定・モデル・一覧を送る', async () => {
  const bad = await server.get('/dashboard-events?t=wrong');
  assert.strictEqual(bad.status, 403);
  const dash = await server.dashboard();
  try {
    assert.strictEqual(dash.status, 200);
    const config = await dash.next((e) => e.type === 'config');
    assert.strictEqual(config.defaultDir, server.dirs.work);
    assert.strictEqual(config.openFolder, false);
    const models = await dash.next((e) => e.type === 'models');
    assert.deepStrictEqual(models.models.map((m) => m.value), ['opus', 'haiku']);
    assert.deepStrictEqual(models.defaultEfforts, ['low', 'medium', 'high']);
    await dash.next((e) => e.type === 'sessions');
  } finally {
    dash.close();
  }
});
