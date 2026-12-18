'use strict';

// 差分の読み取り、作業フォルダ内のファイル配信、フォルダを開く。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, waitFor } = require('./helpers/server');

let server;
let id;
test.before(async () => {
  server = await startServer({ gitRepo: true });
  id = await server.createSession();
});
test.after(() => server?.stop());

const auth = () => ({ headers: { 'X-WebUI-Token': server.token } });

test('差分: 合言葉と会話を確かめる', async () => {
  for (const p of ['/api/diff', '/api/diff/summary', '/api/diff/commits', '/api/diff/commit']) {
    assert.strictEqual((await server.get(`${p}?s=${id}`)).status, 403, p);
    assert.strictEqual((await server.get(`${p}?s=00000000-0000-0000-0000-000000000000`, auth())).status, 404, p);
  }
});

test('差分: 概要・差分・コミット一覧・1コミットを返す', async () => {
  fs.writeFileSync(path.join(server.dirs.work, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(server.dirs.work, 'new.txt'), 'new\n');
  const summary = await server.get(`/api/diff/summary?s=${id}`, auth());
  assert.strictEqual(summary.status, 200);
  assert.deepStrictEqual([summary.json.isRepo, summary.json.branch, summary.json.untrackedCount], [true, 'main', 1]);

  const diff = await server.get(`/api/diff?s=${id}`, auth());
  assert.deepStrictEqual(diff.json.files.map((f) => f.path), ['a.txt']);
  const withNew = await server.get(`/api/diff?s=${id}&untracked=1`, auth());
  assert.deepStrictEqual(withNew.json.files.map((f) => f.path), ['a.txt', 'new.txt']);

  const commits = await server.get(`/api/diff/commits?s=${id}`, auth());
  assert.strictEqual(commits.json.uncommitted, true);
  const head = server.git('rev-parse', 'HEAD').toString().trim();
  const one = await server.get(`/api/diff/commit?s=${id}&id=${head}`, auth());
  assert.strictEqual(one.status, 200);
  assert.deepStrictEqual([one.json.commit.subject, one.json.files.map((f) => f.path)], ['first', ['a.txt']]);
  const worktree = await server.get(`/api/diff/commit?s=${id}&id=WORKTREE`, auth());
  assert.deepStrictEqual(worktree.json.files.map((f) => f.path), ['a.txt']);
});

test('差分: ないブランチ・ないコミットは 400', async () => {
  const badBase = await server.get(`/api/diff?s=${id}&base=nope`, auth());
  assert.strictEqual(badBase.status, 400);
  const badCommit = await server.get(`/api/diff/commit?s=${id}&id=${'0'.repeat(40)}`, auth());
  assert.strictEqual(badCommit.status, 400);
});

test('ファイル配信: 合言葉・会話・作業フォルダの内側かを確かめる', async () => {
  const hello = await waitFor(async () => {
    const stream = await server.events(id);
    const ev = await stream.next((e) => e.type === 'webui_hello');
    stream.close();
    return ev;
  });
  const fileToken = hello.fileToken;
  fs.mkdirSync(path.join(server.dirs.work, 'report dir'));
  fs.writeFileSync(path.join(server.dirs.work, 'report dir', 'r.html'), '<p>hi</p>');
  fs.writeFileSync(path.join(server.dirs.tmp, 'secret.txt'), 'secret');
  fs.symlinkSync(path.join(server.dirs.tmp, 'secret.txt'), path.join(server.dirs.work, 'link.txt'));

  const ok = await server.get(`/files/${fileToken}/${id}/report%20dir/r.html`);
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.text, '<p>hi</p>');
  assert.match(ok.headers['content-type'], /^text\/html/);
  assert.match(ok.headers['content-security-policy'], /^sandbox /);
  assert.strictEqual((await server.get(`/files/${fileToken}/${id}/a.txt`)).headers['content-type'], 'text/plain; charset=utf-8');

  assert.strictEqual((await server.get(`/files/${server.token}/${id}/a.txt`)).status, 403, '操作用の合言葉では読めない');
  assert.strictEqual((await server.get(`/files/${fileToken}/00000000-0000-0000-0000-000000000000/a.txt`)).status, 404);
  assert.strictEqual((await server.get(`/files/${fileToken}/${id}/%2e%2e/secret.txt`)).status, 404);
  assert.strictEqual((await server.get(`/files/${fileToken}/${id}/link.txt`)).status, 404);
  assert.strictEqual((await server.get(`/files/${fileToken}/${id}/report%20dir`)).status, 404);
  const badEncoding = await server.get(`/files/${fileToken}/${id}/%E0%A4%A`);
  assert.deepStrictEqual([badEncoding.status, badEncoding.text], [400, 'bad path']);
});

test('フォルダを開く: 切ってあれば断る', async () => {
  const res = await server.post(`/api/open-folder?s=${id}`, {});
  assert.deepStrictEqual([res.status, res.text], [403, 'open folder disabled']);
  const check = await server.post(`/api/openable-paths?s=${id}`, { paths: ['a.txt'] });
  assert.deepStrictEqual([check.status, check.text], [403, 'open folder disabled']);
});

test('フォルダを開く: 作業フォルダと、その中のファイル・フォルダだけを開く', async () => {
  const opener = await startServer({ env: { WEBUI_OPEN_FOLDER: '1' } });
  try {
    const sid = await opener.createSession();
    fs.writeFileSync(path.join(opener.dirs.work, 'f.txt'), 'x');
    fs.mkdirSync(path.join(opener.dirs.work, 'sub'));
    assert.strictEqual((await opener.post('/api/open-folder?s=00000000-0000-0000-0000-000000000000', {})).status, 404);
    const broken = await opener.request('POST', `/api/open-folder?s=${sid}`, { raw: '[' });
    assert.deepStrictEqual([broken.status, broken.text], [400, 'bad body']);
    assert.strictEqual((await opener.post(`/api/open-folder?s=${sid}`, { path: '../x' })).status, 404);
    assert.strictEqual((await opener.post(`/api/open-folder?s=${sid}`, {})).status, 200);
    assert.strictEqual((await opener.post(`/api/open-folder?s=${sid}`, { path: 'f.txt' })).status, 200);
    assert.strictEqual((await opener.post(`/api/open-folder?s=${sid}`, { path: 'sub/' })).status, 200);
    assert.strictEqual((await opener.post(`/api/open-folder?s=${sid}`, { path: '.' })).status, 404, '作業フォルダそのものはパス指定では開かない');
    const openable = await opener.post(`/api/openable-paths?s=${sid}`, { paths: ['f.txt', 'sub/', 'sub', 'nope.txt', '../x', '.', 1] });
    assert.deepStrictEqual([openable.status, openable.json], [200, { paths: ['f.txt', 'sub/', 'sub'] }]);
    assert.strictEqual((await opener.post(`/api/openable-paths?s=${sid}`, {})).status, 400);
    const log = await waitFor(() => (opener.openLog().split('\n').filter(Boolean).length >= 3 ? opener.openLog() : null), { what: 'open log' });
    const file = path.join(opener.dirs.work, 'f.txt');
    const sub = path.join(opener.dirs.work, 'sub');
    const wsl = /microsoft/i.test(os.release());
    if (wsl) assert.strictEqual(log, `explorer.exe WIN:${opener.dirs.work}\nexplorer.exe /select, WIN:${file}\nexplorer.exe WIN:${sub}\n`);
    else if (process.platform === 'linux') assert.strictEqual(log, `xdg-open ${opener.dirs.work}\nxdg-open ${opener.dirs.work}\nxdg-open ${sub}\n`);

    const other = path.join(opener.dirs.tmp, 'other');
    fs.mkdirSync(other);
    const gone = await opener.createSession({ cwd: other });
    fs.rmdirSync(other);
    assert.strictEqual((await opener.post(`/api/open-folder?s=${gone}`, {})).status, 400);
  } finally {
    await opener.stop();
  }
});
