'use strict';
// 作業フォルダの git 差分を、PR 画面（Files changed）と同じ範囲で組み立てる。
// 範囲は「比べる元ブランチとの分岐点 〜 今の作業ツリー（未コミット分を含む）」。

const { keyedError } = require('./messages');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const GIT_TIMEOUT_MS = 30 * 1000;
const MAX_UNTRACKED_FILES = 300;
const MAX_UNTRACKED_FILE_BYTES = 1024 * 1024;
// git が中身の無い比較元に使う空ツリーの ID（コミットが1本も無いリポジトリ用）。
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// 読み取りだけの git をシェルを通さずに実行する。
// - GIT_OPTIONAL_LOCKS=0: status 等が index を書き換えに行かない（Claude が同時に git を使っても邪魔しない）
// - core.fsmonitor=false / --no-ext-diff / --no-textconv: リポジトリ設定で外部コマンドが動かないようにする
// - core.quotePath=false: 日本語のパスを "\346..." のように符号化させない
function git(cwd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('git', ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    let size = 0;
    let stderr = '';
    let tooLarge = false;
    const timer = setTimeout(() => proc.kill('SIGKILL'), GIT_TIMEOUT_MS);
    proc.stdout.on('data', (c) => {
      size += c.length;
      if (size > MAX_OUTPUT_BYTES) {
        tooLarge = true;
        proc.kill('SIGKILL');
        return;
      }
      chunks.push(c);
    });
    proc.stderr.on('data', (c) => { stderr += c.toString('utf8').slice(0, 4000); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (tooLarge) return reject(keyedError('err.diffTooLarge', {}, 'TOO_LARGE'));
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), stderr });
    });
  });
}

async function gitOk(cwd, args) {
  const r = await git(cwd, args);
  if (r.code !== 0) throw keyedError('err.gitFailed', { command: args[0], detail: r.stderr.trim() });
  return r.stdout;
}

async function repoInfo(cwd) {
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return { isRepo: false };
  const root = top.stdout.trim();
  const hasHead = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
  const branch = hasHead ? (await git(root, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim() : '';
  // origin/HEAD は短い名前だと「origin」になり紛らわしいため、完全な名前で除いてから短くする。
  const branches = (await gitOk(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']))
    .split('\n')
    .filter((r) => r && !(r.startsWith('refs/remotes/') && r.endsWith('/HEAD')))
    .map((r) => r.replace(/^refs\/(heads|remotes)\//, ''));
  return { isRepo: true, root, hasHead, branch, branches };
}

// 会話の画面に出すブランチ名。git でないフォルダは ''、ブランチから外れているときはコミットの短い ID。
async function currentBranch(cwd) {
  const b = await git(cwd, ['symbolic-ref', '-q', '--short', 'HEAD']);
  if (b.code === 0) return b.stdout.trim();
  const h = await git(cwd, ['rev-parse', '--short', 'HEAD']);
  return h.code === 0 ? h.stdout.trim() : '';
}

// 比べる元の既定値。origin の既定ブランチ（例: develop）、無ければよくある名前を順に探す。
async function defaultBase(info) {
  const r = await git(info.root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  const originHead = r.stdout.trim();
  if (r.code === 0 && info.branches.includes(originHead)) return originHead;
  for (const b of ['origin/develop', 'origin/main', 'origin/master', 'develop', 'main', 'master']) {
    if (info.branches.includes(b) && b !== info.branch) return b;
  }
  return '';
}

// base は画面から来るため、実在するブランチ名の一覧にあるものだけ受け付ける（任意の引数を git に渡さない）。
async function resolveRange(info, requestedBase) {
  if (requestedBase && !info.branches.includes(requestedBase)) {
    throw keyedError('err.noSuchBranch', {}, 'BAD_BASE');
  }
  const base = requestedBase || (await defaultBase(info));
  // 分岐点が取れない場合の説明は画面の言語で出すため、ここでは種類（mergeBaseNote）だけ返す。
  if (!info.hasHead) return { base, mergeBase: EMPTY_TREE, mergeBaseLabel: '', mergeBaseNote: 'noCommits' };
  if (!base) return { base: '', mergeBase: 'HEAD', mergeBaseLabel: 'HEAD' };
  const mb = await git(info.root, ['merge-base', base, 'HEAD']);
  if (mb.code !== 0) return { base, mergeBase: 'HEAD', mergeBaseLabel: 'HEAD', mergeBaseNote: 'unrelated' };
  const mergeBase = mb.stdout.trim();
  return { base, mergeBase, mergeBaseLabel: mergeBase.slice(0, 7) };
}

// --name-status -z の出力を読む。パスに空白や改行があっても崩れないよう、パッチ本文ではなくこちらでパスを決める。
function parseNameStatus(out) {
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i < parts.length - 1;) {
    const status = parts[i++];
    if (!status) continue;
    const kind = status[0];
    if (kind === 'R' || kind === 'C') {
      files.push({ status: kind, similarity: Number(status.slice(1)) || 0, oldPath: parts[i++], path: parts[i++] });
    } else {
      const p = parts[i++];
      files.push({ status: kind, oldPath: p, path: p });
    }
  }
  return files;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

// 1ファイル分のパッチ本文を、行番号つきの行に分解する。
function parseFilePatch(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const result = { binary: false, hunks: [], additions: 0, deletions: 0, modeChange: '' };
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of lines) {
    // 種類の変わったファイルは2つ分の見出しを持つ（splitPatch）。見出しの行を変更行として数えない。
    if (line.startsWith('diff --git ')) {
      hunk = null;
      continue;
    }
    if (!hunk) {
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') result.binary = true;
      if (line.startsWith('old mode ')) result.modeChange = line.slice(9);
      if (line.startsWith('new mode ')) result.modeChange += ` → ${line.slice(9)}`;
    }
    const m = HUNK_HEADER.exec(line);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[3]);
      hunk = { oldStart: oldNo, oldLines: m[2] === undefined ? 1 : Number(m[2]), newStart: newNo, newLines: m[4] === undefined ? 1 : Number(m[4]), context: m[5].trim(), lines: [] };
      result.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const mark = line[0];
    const body = line.slice(1);
    if (mark === '+') {
      hunk.lines.push({ t: '+', n: newNo++, s: body });
      result.additions++;
    } else if (mark === '-') {
      hunk.lines.push({ t: '-', o: oldNo++, s: body });
      result.deletions++;
    } else if (mark === ' ') {
      hunk.lines.push({ t: ' ', o: oldNo++, n: newNo++, s: body });
    } else if (mark === '\\') {
      hunk.lines.push({ t: '\\', s: line });
    }
  }
  return result;
}

// パッチ全体を「diff --git」ごとに切り分ける。name-status と同じ引数で出すので並び順は一致する。
// ただし、ファイルとシンボリックリンクの入れ替わり（name-status の T）は、削除と追加の2つが同じ見出しで続けて出る。
// name-status では1件なので、1つにまとめないとそれ以降のファイルの差分が1つずつずれる。
function splitPatch(patch) {
  const chunks = [];
  let current = null;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ') && !(current && current[0] === line)) {
      current = [];
      chunks.push(current);
    }
    if (current) current.push(line);
  }
  return chunks.map((c) => c.join('\n'));
}

async function listUntracked(root) {
  const out = await gitOk(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  return out.split('\0').filter(Boolean);
}

// 未追跡ファイルは git diff に出ないため、全行追加の差分として組み立てる。
function untrackedFile(root, relative) {
  const file = { status: 'A', untracked: true, path: relative, oldPath: relative, binary: false, hunks: [], additions: 0, deletions: 0, modeChange: '' };
  const full = path.join(root, relative);
  let stat;
  try {
    stat = fs.lstatSync(full);
  } catch (e) {
    return null;
  }
  let text;
  if (stat.isSymbolicLink()) {
    text = fs.readlinkSync(full);
  } else if (!stat.isFile()) {
    return null;
  } else if (stat.size > MAX_UNTRACKED_FILE_BYTES) {
    file.tooLarge = true;
    return file;
  } else {
    const buf = fs.readFileSync(full);
    // git と同じく、先頭 8000 バイトに NUL があればバイナリとみなす。
    if (buf.subarray(0, 8000).includes(0)) {
      file.binary = true;
      return file;
    }
    text = buf.toString('utf8');
  }
  const lines = text.split('\n');
  const noNewline = lines[lines.length - 1] !== '';
  if (!noNewline) lines.pop();
  if (lines.length === 0) return file;
  const hunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, context: '', lines: lines.map((s, i) => ({ t: '+', n: i + 1, s })) };
  if (noNewline) hunk.lines.push({ t: '\\', s: '\\ No newline at end of file' });
  file.hunks.push(hunk);
  file.additions = lines.length;
  return file;
}

// 画面の「差分」ページが最初に読む情報。
async function summary(cwd, requestedBase) {
  const info = await repoInfo(cwd);
  if (!info.isRepo) return { isRepo: false };
  const range = await resolveRange(info, requestedBase);
  const untracked = await listUntracked(info.root);
  return {
    isRepo: true,
    root: info.root,
    branch: info.branch,
    branches: info.branches,
    base: range.base,
    mergeBase: range.mergeBaseLabel,
    mergeBaseNote: range.mergeBaseNote,
    untrackedCount: untracked.length,
  };
}

// from と to（省略時は今の作業ツリー）の差分を、ファイルごとに分解して返す。
async function diffFiles(root, from, to) {
  const revs = to ? [from, to] : [from];
  const common = ['--no-color', '--no-ext-diff', '--no-textconv', '-M', ...revs, '--'];
  const nameStatus = parseNameStatus(await gitOk(root, ['diff', '--name-status', '-z', ...common]));
  const patches = splitPatch(await gitOk(root, ['diff', '--patch', ...common]));
  return nameStatus.map((f, i) => ({ ...f, ...parseFilePatch(patches[i] || '') }));
}

async function withUntracked(root, files, includeUntracked) {
  const untracked = await listUntracked(root);
  if (includeUntracked) {
    for (const p of untracked.slice(0, MAX_UNTRACKED_FILES)) {
      const f = untrackedFile(root, p);
      if (f) files.push(f);
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { untrackedCount: untracked.length, untrackedTruncated: includeUntracked && untracked.length > MAX_UNTRACKED_FILES };
}

async function diff(cwd, requestedBase, includeUntracked) {
  const info = await repoInfo(cwd);
  if (!info.isRepo) return { isRepo: false };
  const range = await resolveRange(info, requestedBase);
  // 比べる元のコミットと「今の作業ツリー」を比べる（コミット済み＋ステージ済み＋未ステージをまとめて）。
  const files = await diffFiles(info.root, range.mergeBase);
  const extra = await withUntracked(info.root, files, includeUntracked);
  return {
    isRepo: true,
    root: info.root,
    branch: info.branch,
    base: range.base,
    mergeBase: range.mergeBaseLabel,
    ...extra,
    files,
  };
}

const COMMIT_ID = /^[0-9a-f]{40}$/;

// 分岐点から HEAD までのコミット（古い順。GitHub の Commits タブと同じ並び）。
async function commits(cwd, requestedBase) {
  const info = await repoInfo(cwd);
  if (!info.isRepo) return { isRepo: false };
  const range = await resolveRange(info, requestedBase);
  let list = [];
  // コミットが1つもないとき、分岐点は空ツリー（40 桁）になるが、HEAD が無いので log は失敗する。
  if (info.hasHead && COMMIT_ID.test(range.mergeBase)) {
    const out = await gitOk(info.root, ['log', '--reverse', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x1e', `${range.mergeBase}..HEAD`]);
    list = out.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
      const [id, short, author, date, subject, body] = r.split('\x1f');
      return { id, short, author, date, subject, body: (body || '').trim() };
    });
  }
  // 未コミットの変更があれば、最後に「未コミット」として並べる（コミット前の作業を同じ形で見るため）。
  const dirty = info.hasHead && (await git(info.root, ['diff', '--quiet', 'HEAD', '--'])).code === 1;
  return { isRepo: true, commits: list, uncommitted: dirty };
}

// 1 コミット分の差分（親との比較）。id が WORKTREE なら HEAD と今の作業ツリーの差分。
async function commitDiff(cwd, id, includeUntracked) {
  const info = await repoInfo(cwd);
  if (!info.isRepo) return { isRepo: false };
  if (id === 'WORKTREE') {
    const files = info.hasHead ? await diffFiles(info.root, 'HEAD') : [];
    const extra = await withUntracked(info.root, files, includeUntracked);
    return { isRepo: true, commit: { id, subject: '' }, ...extra, files };
  }
  // 画面から来る値なので、40 桁の16進（引数として解釈されない形）で、実在するコミットだけ受け付ける。
  if (!COMMIT_ID.test(id) || (await git(info.root, ['cat-file', '-e', `${id}^{commit}`])).code !== 0) {
    throw keyedError('err.noSuchCommit', {}, 'BAD_BASE');
  }
  const meta = (await gitOk(info.root, ['log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s%x1f%b', id])).split('\x1f');
  const [, short, author, date, parents, subject, body] = meta;
  // マージコミットは最初の親と比べる。親が無い最初のコミットは空ツリーと比べる。
  const parent = parents.trim().split(' ')[0] || EMPTY_TREE;
  const files = await diffFiles(info.root, parent, id);
  return { isRepo: true, commit: { id, short, author, date, subject, body: (body || '').trim() }, untrackedCount: 0, files };
}

module.exports = { summary, diff, commits, commitDiff, currentBranch, parseFilePatch, parseNameStatus };
