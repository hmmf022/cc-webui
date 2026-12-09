'use strict';
// PR 画面（Files changed）風の差分ページ。表示はすべて textContent で組み立てる（差分の中身を HTML として解釈させない）。
(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get('t') || '';
  const sessionId = params.get('s') || '';
  const $ = (id) => document.getElementById(id);
  const filesEl = $('files');
  const treeEl = $('tree');
  const statusEl = $('status');
  const baseInput = $('base');
  const untrackedBox = $('untracked');

  // 行数がこれを超えるファイルは、開くまで描画しない（GitHub の「Load diff」と同じ）。
  const LARGE_FILE_LINES = 1500;
  const STATUS_LABELS = { A: '追加', D: '削除', M: '変更', R: '名前変更', C: 'コピー', T: '種類変更', U: '未マージ' };

  let view = localStorage.getItem('diffView') === 'unified' ? 'unified' : 'split';
  let base = params.get('base') || '';
  let data = null;
  // 再読み込みしても、閉じたファイル・開いた大きいファイルはそのままにする。
  const collapsed = new Set();
  const expandedLarge = new Set();
  let branchSet = new Set();
  // Files changed（全体）か Commits（1コミットずつ）か。commitId が空ならコミット一覧を出す。
  let tab = params.get('tab') === 'commits' ? 'commits' : 'files';
  let commitId = params.get('commit') || '';
  let commitList = { commits: [], uncommitted: false };
  // 折りたたみ等の状態は、同じパスでもコミットごとに別に持つ。
  const keyOf = (file) => `${tab === 'commits' ? commitId : ''}:${file.path}`;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const api = async (pathname, query) => {
    const q = new URLSearchParams({ s: sessionId, ...query });
    const res = await fetch(`${pathname}?${q}`, { headers: { 'X-WebUI-Token': token } });
    const text = await res.text();
    if (!res.ok) throw new Error(text || `${res.status}`);
    return JSON.parse(text);
  };

  // ---------- 1ファイル分の表 ----------

  const numCell = (n) => el('td', 'num', n === undefined ? '' : String(n));
  const codeCell = (kind, text) => {
    const td = el('td', `code ${kind}`);
    td.appendChild(el('span', 'code-text', text));
    return td;
  };

  const hunkRow = (hunk, colspan) => {
    const tr = el('tr', 'hunk');
    const td = el('td', '', `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.context}`);
    td.colSpan = colspan;
    tr.appendChild(td);
    return tr;
  };

  const noteRow = (text, colspan) => {
    const tr = el('tr', 'nl-note');
    const td = el('td', '', text);
    td.colSpan = colspan;
    tr.appendChild(td);
    return tr;
  };

  const unifiedTable = (file) => {
    const table = el('table', 'diff-table unified');
    // 表は table-layout: fixed なので、列幅を colgroup で決めないと等分になる。
    const colgroup = el('colgroup');
    for (const c of ['num', 'num', 'code']) colgroup.appendChild(el('col', `col-${c}`));
    table.appendChild(colgroup);
    const tbody = el('tbody');
    for (const hunk of file.hunks) {
      tbody.appendChild(hunkRow(hunk, 3));
      for (const line of hunk.lines) {
        if (line.t === '\\') {
          tbody.appendChild(noteRow(line.s, 3));
          continue;
        }
        const kind = line.t === '+' ? 'add' : line.t === '-' ? 'del' : 'ctx';
        const tr = el('tr', kind);
        tr.appendChild(numCell(line.o));
        tr.appendChild(numCell(line.n));
        tr.appendChild(codeCell(kind, `${line.t === ' ' ? ' ' : line.t} ${line.s}`));
        tbody.appendChild(tr);
      }
    }
    table.appendChild(tbody);
    return table;
  };

  // 左右並び。連続する削除行と追加行を上から順に対にして、同じ行に並べる。
  const splitTable = (file) => {
    const table = el('table', 'diff-table split');
    const colgroup = el('colgroup');
    for (const c of ['num', 'code', 'num', 'code']) colgroup.appendChild(el('col', `col-${c}`));
    table.appendChild(colgroup);
    const tbody = el('tbody');
    const row = (left, right) => {
      const tr = el('tr');
      tr.appendChild(numCell(left ? left.o : undefined));
      tr.appendChild(left ? codeCell(left.t === '-' ? 'del' : 'ctx', left.s) : el('td', 'code empty'));
      tr.appendChild(numCell(right ? right.n : undefined));
      tr.appendChild(right ? codeCell(right.t === '+' ? 'add' : 'ctx', right.s) : el('td', 'code empty'));
      tbody.appendChild(tr);
    };
    for (const hunk of file.hunks) {
      tbody.appendChild(hunkRow(hunk, 4));
      const lines = hunk.lines;
      for (let i = 0; i < lines.length;) {
        const line = lines[i];
        if (line.t === '\\') {
          tbody.appendChild(noteRow(line.s, 4));
          i++;
        } else if (line.t === ' ') {
          row(line, line);
          i++;
        } else {
          const dels = [];
          const adds = [];
          while (i < lines.length && (lines[i].t === '-' || (lines[i].t === '\\' && dels.length && !adds.length))) {
            if (lines[i].t === '-') dels.push(lines[i]);
            i++;
          }
          while (i < lines.length && (lines[i].t === '+' || (lines[i].t === '\\' && adds.length))) {
            if (lines[i].t === '+') adds.push(lines[i]);
            i++;
          }
          for (let k = 0; k < Math.max(dels.length, adds.length); k++) row(dels[k], adds[k]);
        }
      }
    }
    table.appendChild(tbody);
    return table;
  };

  const lineCount = (file) => file.hunks.reduce((sum, h) => sum + h.lines.length, 0);

  const fileBody = (file) => {
    const body = el('div', 'diff-file-body');
    const notes = [];
    if (file.modeChange) notes.push(`権限: ${file.modeChange}`);
    if (file.status === 'R' || file.status === 'C') notes.push(`${file.oldPath} から${STATUS_LABELS[file.status]}（${file.similarity}% 同じ）`);
    if (file.tooLarge) notes.push('1MB を超えるため表示しません。');
    else if (file.binary) notes.push('バイナリファイルのため表示しません。');
    else if (file.hunks.length === 0 && !file.modeChange && file.status !== 'R') notes.push('空のファイルです。');
    for (const n of notes) body.appendChild(el('div', 'diff-note', n));
    if (file.hunks.length === 0) return body;

    const count = lineCount(file);
    if (count > LARGE_FILE_LINES && !expandedLarge.has(keyOf(file))) {
      const more = el('button', 'plain load-large', `大きい差分です（${count} 行）。表示する`);
      more.type = 'button';
      more.addEventListener('click', () => {
        expandedLarge.add(keyOf(file));
        body.replaceWith(fileBody(file));
      });
      body.appendChild(more);
      return body;
    }
    const wrap = el('div', 'diff-table-wrap');
    wrap.appendChild(view === 'split' ? splitTable(file) : unifiedTable(file));
    body.appendChild(wrap);
    return body;
  };

  const fileSection = (file, index) => {
    const section = el('section', 'diff-file');
    section.id = `file-${index}`;
    if (collapsed.has(keyOf(file))) section.classList.add('collapsed');
    const head = el('div', 'diff-file-head');
    const caret = el('button', 'caret', '▾');
    caret.type = 'button';
    caret.title = '折りたたむ／開く';
    caret.setAttribute('aria-expanded', String(!collapsed.has(keyOf(file))));
    caret.addEventListener('click', () => {
      const nowCollapsed = section.classList.toggle('collapsed');
      caret.setAttribute('aria-expanded', String(!nowCollapsed));
      if (nowCollapsed) collapsed.add(keyOf(file));
      else collapsed.delete(keyOf(file));
    });
    head.appendChild(caret);
    head.appendChild(el('span', `badge status-${file.status}`, file.untracked ? '未追跡' : STATUS_LABELS[file.status] || file.status));
    const name = el('span', 'diff-path');
    if (file.oldPath && file.oldPath !== file.path) {
      name.appendChild(el('span', 'old-path', file.oldPath));
      name.appendChild(document.createTextNode(' → '));
    }
    name.appendChild(document.createTextNode(file.path));
    head.appendChild(name);
    const stat = el('span', 'diff-stat');
    stat.appendChild(el('span', 'plus', `+${file.additions}`));
    stat.appendChild(el('span', 'minus', `−${file.deletions}`));
    head.appendChild(stat);
    section.appendChild(head);
    section.appendChild(fileBody(file));
    return section;
  };

  // ---------- 左のファイル一覧（フォルダごと） ----------

  const renderTree = (files) => {
    treeEl.replaceChildren();
    const groups = new Map();
    files.forEach((file, index) => {
      const slash = file.path.lastIndexOf('/');
      const dir = slash < 0 ? '' : file.path.slice(0, slash);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push({ file, index, name: file.path.slice(slash + 1) });
    });
    for (const [dir, items] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (dir) treeEl.appendChild(el('div', 'tree-dir', `${dir}/`));
      for (const { file, index, name } of items) {
        const a = el('a', `tree-file${dir ? ' nested' : ''}`);
        a.href = `#file-${index}`;
        a.appendChild(el('span', `tree-mark status-${file.status}`, file.untracked ? '?' : file.status));
        a.appendChild(el('span', 'tree-name', name));
        a.title = file.path;
        a.addEventListener('click', (e) => {
          e.preventDefault();
          const section = $(`file-${index}`);
          if (section.classList.contains('collapsed')) section.querySelector('.caret').click();
          section.scrollIntoView({ block: 'start' });
        });
        treeEl.appendChild(a);
      }
    }
  };

  const formatDate = (iso) => new Date(iso).toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

  const setUrl = () => {
    // 読み直しても同じ画面で開くよう、URL に残す。
    const q = new URLSearchParams(location.search);
    if (base) q.set('base', base);
    else q.delete('base');
    if (tab === 'commits') q.set('tab', 'commits');
    else q.delete('tab');
    if (tab === 'commits' && commitId) q.set('commit', commitId);
    else q.delete('commit');
    history.replaceState(null, '', `${location.pathname}?${q}`);
  };

  const commitEntries = () => [
    ...commitList.commits,
    ...(commitList.uncommitted ? [{ id: 'WORKTREE', subject: '未コミットの変更', uncommitted: true }] : []),
  ];

  const setTotals = (files) => {
    const totals = $('totals');
    if (!files) {
      totals.replaceChildren();
      return;
    }
    const add = files.reduce((n, f) => n + f.additions, 0);
    const del = files.reduce((n, f) => n + f.deletions, 0);
    totals.replaceChildren(el('span', '', `${files.length} ファイル `), el('span', 'plus', `+${add}`), el('span', '', ' '), el('span', 'minus', `−${del}`));
  };

  const updateTabs = () => {
    $('tab-files').setAttribute('aria-selected', String(tab === 'files'));
    $('tab-commits').setAttribute('aria-selected', String(tab === 'commits'));
    $('count-commits').textContent = String(commitEntries().length);
    // 未追跡ファイルは、作業ツリーを含む表示（全体・未コミット）でだけ意味がある。
    $('untracked-wrap').hidden = !(tab === 'files' || commitId === 'WORKTREE');
    document.body.classList.toggle('commit-list-mode', tab === 'commits' && !commitId);
  };

  const renderFiles = (files, before) => {
    const scrollTop = filesEl.scrollTop;
    filesEl.replaceChildren();
    if (before) filesEl.appendChild(before);
    setTotals(files);
    if (data.untrackedCount !== undefined) $('untracked-label').textContent = `未追跡 ${data.untrackedCount} 件を表示`;
    if (data.untrackedTruncated) statusEl.textContent = '未追跡が多いため、先頭 300 件だけ表示しています。';
    renderTree(files);
    if (files.length === 0) filesEl.appendChild(el('p', 'diff-empty', '変更はありません。'));
    files.forEach((file, i) => filesEl.appendChild(fileSection(file, i)));
    filesEl.scrollTop = scrollTop;
  };

  const openCommit = (id) => {
    commitId = id;
    filesEl.scrollTop = 0;
    setUrl();
    load();
  };

  const navButton = (label, id) => {
    const b = el('button', 'plain small', label);
    b.type = 'button';
    if (id === null) b.disabled = true;
    else b.addEventListener('click', () => openCommit(id));
    return b;
  };

  // 1コミット表示の上に出す見出し（GitHub のコミット画面と同じく、前後のコミットへ移れる）。
  const commitHeader = (commit) => {
    const entries = commitEntries();
    const idx = entries.findIndex((e) => e.id === commit.id);
    const box = el('div', 'commit-head');
    const nav = el('div', 'commit-nav');
    nav.appendChild(navButton('← コミット一覧', ''));
    nav.appendChild(navButton('前へ', idx > 0 ? entries[idx - 1].id : null));
    nav.appendChild(navButton('次へ', idx >= 0 && idx < entries.length - 1 ? entries[idx + 1].id : null));
    if (idx >= 0) nav.appendChild(el('span', 'meta', `${idx + 1} / ${entries.length}`));
    box.appendChild(nav);
    box.appendChild(el('h2', 'commit-subject', commit.subject));
    if (commit.body) box.appendChild(el('pre', 'commit-body', commit.body));
    if (commit.short) box.appendChild(el('div', 'meta', `${commit.short} · ${commit.author} · ${formatDate(commit.date)}`));
    return box;
  };

  const renderCommitList = () => {
    filesEl.replaceChildren();
    treeEl.replaceChildren();
    setTotals(null);
    const entries = commitEntries();
    if (entries.length === 0) {
      filesEl.appendChild(el('p', 'diff-empty', '比べる元からのコミットも、未コミットの変更もありません。'));
      return;
    }
    const list = el('ol', 'commit-list');
    for (const c of entries) {
      const li = el('li', c.uncommitted ? 'uncommitted' : '');
      const title = el('button', 'commit-link', c.subject);
      title.type = 'button';
      title.addEventListener('click', () => openCommit(c.id));
      li.appendChild(title);
      if (!c.uncommitted) {
        li.appendChild(el('div', 'meta', `${c.short} · ${c.author} · ${formatDate(c.date)}`));
        if (c.body) li.appendChild(el('div', 'commit-body-first', c.body.split('\n')[0]));
      } else {
        li.appendChild(el('div', 'meta', 'まだコミットしていない、作業ツリーの変更'));
      }
      list.appendChild(li);
    }
    filesEl.appendChild(list);
  };

  const render = () => {
    updateTabs();
    if (tab === 'commits' && !commitId) return renderCommitList();
    if (tab === 'commits') return data && data.commit ? renderFiles(data.files, commitHeader(data.commit)) : undefined;
    return renderFiles(data.files, null);
  };

  // ---------- 読み込み ----------

  let loading = false;
  const load = async () => {
    if (loading) return;
    loading = true;
    statusEl.textContent = '読み込み中…';
    try {
      const summary = await api('/api/diff/summary', { base });
      if (!summary.isRepo) {
        treeEl.replaceChildren();
        filesEl.replaceChildren(el('p', 'diff-empty', 'この作業フォルダは git の管理下にありません。'));
        statusEl.textContent = '';
        return;
      }
      branchSet = new Set(summary.branches);
      $('branches').replaceChildren(...summary.branches.map((b) => {
        const o = el('option');
        o.value = b;
        return o;
      }));
      base = summary.base;
      baseInput.value = base;
      $('repo').textContent = summary.root;
      $('branch').textContent = summary.branch || '（ブランチなし）';
      $('merge-base').textContent = summary.base ? `分岐点 ${summary.mergeBase}` : '比べる元なし（未コミット分だけ）';
      commitList = await api('/api/diff/commits', { base });
      // 表示中のコミットが範囲から外れた（比べる元を変えた等）ら一覧に戻す。
      if (commitId && !commitEntries().some((c) => c.id === commitId)) {
        commitId = '';
        setUrl();
      }
      const untracked = untrackedBox.checked ? '1' : '0';
      if (tab === 'files') data = await api('/api/diff', { base, untracked });
      else if (commitId) data = await api('/api/diff/commit', { id: commitId, untracked });
      statusEl.textContent = '';
      render();
    } catch (err) {
      statusEl.textContent = `読み込めませんでした: ${err.message}`;
    } finally {
      loading = false;
    }
  };

  const setTab = (next) => {
    tab = next;
    commitId = '';
    filesEl.scrollTop = 0;
    setUrl();
    load();
  };
  $('tab-files').addEventListener('click', () => setTab('files'));
  $('tab-commits').addEventListener('click', () => setTab('commits'));

  const setView = (next) => {
    view = next;
    localStorage.setItem('diffView', next);
    $('view-split').setAttribute('aria-pressed', String(next === 'split'));
    $('view-unified').setAttribute('aria-pressed', String(next === 'unified'));
    if (data || tab === 'commits') render();
  };

  $('view-split').addEventListener('click', () => setView('split'));
  $('view-unified').addEventListener('click', () => setView('unified'));
  $('reload').addEventListener('click', load);
  untrackedBox.addEventListener('change', load);
  $('base-form').addEventListener('submit', (e) => e.preventDefault());
  baseInput.addEventListener('change', () => {
    const next = baseInput.value.trim();
    if (!branchSet.has(next)) {
      statusEl.textContent = `「${next}」というブランチはありません。`;
      baseInput.value = base;
      return;
    }
    base = next;
    setUrl();
    load();
  });

  // Claude の応答が終わったら（応答中・許可待ち → それ以外）読み直す。
  let lastStatus = null;
  const events = new EventSource(`/dashboard-events?t=${encodeURIComponent(token)}`);
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    if (ev.type !== 'sessions') return;
    const me = ev.sessions.find((s) => s.id === sessionId);
    if (!me) return;
    if (!document.title.includes('｜') && me.title) document.title = `差分｜${me.title} - Claude Code`;
    const busy = (s) => s === 'responding' || s === 'permission';
    if (busy(lastStatus) && !busy(me.status)) load();
    lastStatus = me.status;
  };

  setView(view);
  load();
})();
