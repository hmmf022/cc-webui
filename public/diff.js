'use strict';
// PR 画面（Files changed）風の差分ページ。表示はすべて textContent で組み立てる（差分の中身を HTML として解釈させない）。
(() => {
  const { t } = window.I18N;
  window.I18N.apply();
  const params = new URLSearchParams(location.search);
  const { token } = window.Auth;
  const sessionId = params.get('s') || '';
  const $ = (id) => document.getElementById(id);
  const filesEl = $('files');
  const treeEl = $('tree');
  const statusEl = $('status');
  const baseInput = $('base');
  const untrackedBox = $('untracked');

  // 行数がこれを超えるファイルは、開くまで描画しない（GitHub の「Load diff」と同じ）。
  const LARGE_FILE_LINES = 1500;
  // 書き溜めたコメントを見分ける ID。crypto.randomUUID は https か localhost でしか使えず、
  // LAN から http で開くと止まるため、どこでも使える getRandomValues で作る。
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const statusLabel = (s) => ('ADMRCTU'.includes(s) ? t(`diff.status${s}`) : s);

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

  // 行番号のセルは押してコメントを付ける場所。side は old（変更前）／new（変更後）。
  const numCell = (n, side) => {
    const td = el('td', 'num', n === undefined ? '' : String(n));
    if (n !== undefined) {
      td.dataset.side = side;
      td.dataset.no = String(n);
      td.title = t('comment.lineTitle');
    }
    return td;
  };
  const markRow = (tr, o, n) => {
    if (o !== undefined) tr.dataset.o = String(o);
    if (n !== undefined) tr.dataset.n = String(n);
    return tr;
  };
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
        const tr = markRow(el('tr', kind), line.o, line.n);
        tr.appendChild(numCell(line.o, 'old'));
        tr.appendChild(numCell(line.n, 'new'));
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
      const tr = markRow(el('tr'), left ? left.o : undefined, right ? right.n : undefined);
      tr.appendChild(numCell(left ? left.o : undefined, 'old'));
      tr.appendChild(left ? codeCell(left.t === '-' ? 'del' : 'ctx', left.s) : el('td', 'code empty'));
      tr.appendChild(numCell(right ? right.n : undefined, 'new'));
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

  // ---------- コメント（書き溜めて Claude に送る） ----------
  // 書き溜めは読み直しても消えないよう localStorage に置く。送ったら消す（行がずれて残しても誤解を生むため）。
  const DRAFT_KEY = `diffDrafts:${sessionId}`;
  const loadDrafts = () => {
    try {
      const list = JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]');
      // 送信待ちは画面を開いている間だけ。読み直したら書き溜めに戻す（二重送信を避ける）。
      return Array.isArray(list) ? list.map((d) => ({ ...d, queued: false })) : [];
    } catch (e) {
      return [];
    }
  };
  let drafts = loadDrafts();
  const saveDrafts = () => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
    } catch (e) {
      // 保存できなくても、開いている間は使える。
    }
  };
  let sessionBusy = null;
  let anchor = null;
  let composer = null;
  let pendingReload = false;

  const scopeKey = () => (tab === 'files' ? `files:${base}` : `commit:${commitId}`);
  const scopeLabel = () => {
    if (tab === 'files') return base ? t('diff.scopeRange', { base }) : t('diff.uncommitted');
    if (commitId === 'WORKTREE') return t('diff.uncommitted');
    return data && data.commit
      ? t('diff.scopeCommit', { short: data.commit.short, subject: data.commit.subject })
      : t('diff.scopeCommitShort', { short: commitId.slice(0, 7) });
  };
  const rangeLabel = (d) => t('diff.range', {
    lines: d.start === d.end ? t('diff.line', { n: d.start }) : t('diff.lines', { start: d.start, end: d.end }),
    side: d.side === 'new' ? t('diff.sideNew') : t('diff.sideOld'),
  });

  const snippetOf = (file, side, start, end) => {
    const out = [];
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        const no = side === 'new' ? line.n : line.o;
        const onSide = side === 'new' ? line.t !== '-' : line.t !== '+';
        if (line.t !== '\\' && onSide && no >= start && no <= end) out.push({ mark: line.t, no, s: line.s });
      }
    }
    return out;
  };

  // コードの中に ``` があっても囲みが壊れないよう、中身より長いバッククォートで囲む。
  const fenceFor = (text) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

  const composeMessage = (items) => {
    const parts = [t('comment.intro')];
    items.forEach((d, i) => {
      const code = d.snippet.map((l) => `${String(l.no).padStart(4)} ${l.mark} ${l.s}`).join('\n');
      const fence = fenceFor(code);
      parts.push(`## ${i + 1}. ${d.path} ${rangeLabel(d)}\n${t('comment.target', { scope: d.scopeLabel })}\n${fence}\n${code}\n${fence}\n${d.body}`);
    });
    return parts.join('\n\n');
  };

  const clearSelection = () => {
    for (const tr of filesEl.querySelectorAll('tr.selected')) tr.classList.remove('selected');
  };

  const closeComposer = () => {
    if (composer) composer.remove();
    composer = null;
    clearSelection();
    if (pendingReload) {
      pendingReload = false;
      load();
    }
  };

  const rowsInRange = (table, side, start, end) => [...table.querySelectorAll('tbody tr')].filter((tr) => {
    const v = Number(side === 'new' ? tr.dataset.n : tr.dataset.o);
    return v >= start && v <= end;
  });

  const fullRow = (table, className) => {
    const tr = el('tr', className);
    const td = el('td');
    td.colSpan = table.classList.contains('split') ? 4 : 3;
    tr.appendChild(td);
    return { tr, td };
  };

  const openComposer = (table, file, side, start, end) => {
    if (composer) composer.remove();
    clearSelection();
    const rows = rowsInRange(table, side, start, end);
    rows.forEach((tr) => tr.classList.add('selected'));
    const { tr, td } = fullRow(table, 'comment-row');
    const box = el('div', 'comment-box');
    box.appendChild(el('div', 'comment-target', `${file.path} ${rangeLabel({ side, start, end })}`));
    const textarea = el('textarea');
    textarea.rows = 3;
    textarea.placeholder = t('comment.placeholder');
    box.appendChild(textarea);
    const actions = el('div', 'comment-actions');
    const make = () => ({
      id: newId(), scope: scopeKey(), scopeLabel: scopeLabel(), path: file.path, side, start, end,
      snippet: snippetOf(file, side, start, end), body: textarea.value.trim(), queued: false,
    });
    const addDraft = () => {
      if (!textarea.value.trim()) return;
      drafts.push(make());
      saveDrafts();
      closeComposer();
      render();
    };
    const sendNow = () => {
      if (!textarea.value.trim()) return;
      drafts.push({ ...make(), queued: true });
      saveDrafts();
      closeComposer();
      render();
      flushQueue();
    };
    const bAdd = el('button', '', t('comment.add'));
    const bSend = el('button', 'plain', t('comment.sendNow'));
    const bCancel = el('button', 'plain', t('comment.cancel'));
    for (const b of [bAdd, bSend, bCancel]) b.type = 'button';
    bAdd.addEventListener('click', addDraft);
    bSend.addEventListener('click', sendNow);
    bCancel.addEventListener('click', closeComposer);
    textarea.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        addDraft();
      } else if (e.key === 'Escape') {
        closeComposer();
      }
    });
    actions.append(bAdd, bSend, bCancel);
    box.appendChild(actions);
    td.appendChild(box);
    (rows[rows.length - 1] || table.querySelector('tbody tr:last-child')).after(tr);
    composer = tr;
    textarea.focus();
  };

  // 行番号のクリックで選び、書き溜めたコメントをその行の下に出す。
  const attachComments = (table, file) => {
    table.addEventListener('click', (e) => {
      const cell = e.target.closest('td.num[data-no]');
      if (!cell) return;
      const side = cell.dataset.side;
      const no = Number(cell.dataset.no);
      let start = no;
      let end = no;
      if (e.shiftKey && anchor && anchor.path === file.path && anchor.side === side) {
        start = Math.min(anchor.no, no);
        end = Math.max(anchor.no, no);
      } else {
        anchor = { path: file.path, side, no };
      }
      openComposer(table, file, side, start, end);
    });
    for (const d of drafts) {
      if (d.scope !== scopeKey() || d.path !== file.path) continue;
      const rows = rowsInRange(table, d.side, d.end, d.end);
      if (!rows.length) continue;
      const { tr, td } = fullRow(table, 'draft-row');
      const box = el('div', `draft-box${d.queued ? ' queued' : ''}`);
      box.appendChild(el('div', 'comment-target', `${d.queued ? t('comment.queued') : t('comment.draft')}: ${rangeLabel(d)}`));
      box.appendChild(el('div', 'draft-body', d.body));
      if (!d.queued) {
        const del = el('button', 'plain small', t('comment.delete'));
        del.type = 'button';
        del.addEventListener('click', () => {
          drafts = drafts.filter((x) => x.id !== d.id);
          saveDrafts();
          render();
        });
        box.appendChild(del);
      }
      td.appendChild(box);
      rows[rows.length - 1].after(tr);
    }
  };

  const updateReviewBar = () => {
    const bar = $('review-bar');
    const waiting = drafts.filter((d) => d.queued);
    const pending = drafts.filter((d) => !d.queued);
    bar.hidden = drafts.length === 0;
    $('review-count').textContent = waiting.length
      ? t('comment.waiting', { n: waiting.length })
      : t('comment.pending', { n: pending.length });
    $('review-send').hidden = pending.length === 0;
    $('review-clear').hidden = pending.length === 0;
    $('review-cancel').hidden = waiting.length === 0;
  };

  let sending = false;
  const flushQueue = async () => {
    updateReviewBar();
    const items = drafts.filter((d) => d.queued);
    // 応答中（または状態がまだ分からない間）は送らずに待つ。応答が終わった通知で呼び直す。
    if (!items.length || sending || sessionBusy !== false) return;
    sending = true;
    try {
      const res = await fetch(`/send?s=${encodeURIComponent(sessionId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
        body: JSON.stringify({ text: composeMessage(items) }),
      });
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      const sent = new Set(items.map((d) => d.id));
      drafts = drafts.filter((d) => !sent.has(d.id));
      saveDrafts();
      sessionBusy = true;
      statusEl.textContent = t('comment.sent', { n: items.length });
      render();
    } catch (err) {
      for (const d of items) d.queued = false;
      saveDrafts();
      statusEl.textContent = t('comment.sendFailed', { detail: err.message });
      render();
    } finally {
      sending = false;
      updateReviewBar();
    }
  };

  $('review-send').addEventListener('click', () => {
    for (const d of drafts) d.queued = true;
    saveDrafts();
    render();
    flushQueue();
  });
  $('review-cancel').addEventListener('click', () => {
    for (const d of drafts) d.queued = false;
    saveDrafts();
    render();
  });
  $('review-clear').addEventListener('click', () => {
    drafts = drafts.filter((d) => d.queued);
    saveDrafts();
    render();
  });

  const lineCount = (file) => file.hunks.reduce((sum, h) => sum + h.lines.length, 0);

  const fileBody = (file) => {
    const body = el('div', 'diff-file-body');
    const notes = [];
    if (file.modeChange) notes.push(t('diff.mode', { mode: file.modeChange }));
    if (file.status === 'R' || file.status === 'C') notes.push(t('diff.renamedFrom', { from: file.oldPath, how: statusLabel(file.status), pct: file.similarity }));
    if (file.tooLarge) notes.push(t('diff.tooLarge'));
    else if (file.binary) notes.push(t('diff.binary'));
    else if (file.hunks.length === 0 && !file.modeChange && file.status !== 'R') notes.push(t('diff.emptyFile'));
    for (const n of notes) body.appendChild(el('div', 'diff-note', n));
    if (file.hunks.length === 0) return body;

    const count = lineCount(file);
    if (count > LARGE_FILE_LINES && !expandedLarge.has(keyOf(file))) {
      const more = el('button', 'plain load-large', t('diff.largeDiff', { n: count }));
      more.type = 'button';
      more.addEventListener('click', () => {
        expandedLarge.add(keyOf(file));
        body.replaceWith(fileBody(file));
      });
      body.appendChild(more);
      return body;
    }
    const wrap = el('div', 'diff-table-wrap');
    const table = view === 'split' ? splitTable(file) : unifiedTable(file);
    attachComments(table, file);
    wrap.appendChild(table);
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
    caret.title = t('diff.toggleFile');
    caret.setAttribute('aria-expanded', String(!collapsed.has(keyOf(file))));
    caret.addEventListener('click', () => {
      const nowCollapsed = section.classList.toggle('collapsed');
      caret.setAttribute('aria-expanded', String(!nowCollapsed));
      if (nowCollapsed) collapsed.add(keyOf(file));
      else collapsed.delete(keyOf(file));
    });
    head.appendChild(caret);
    head.appendChild(el('span', `badge status-${file.status}`, file.untracked ? t('diff.untracked') : statusLabel(file.status)));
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

  const formatDate = (iso) => new Date(iso).toLocaleString(window.I18N.locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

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
    ...(commitList.uncommitted ? [{ id: 'WORKTREE', subject: t('diff.uncommitted'), uncommitted: true }] : []),
  ];

  const setTotals = (files) => {
    const totals = $('totals');
    if (!files) {
      totals.replaceChildren();
      return;
    }
    const add = files.reduce((n, f) => n + f.additions, 0);
    const del = files.reduce((n, f) => n + f.deletions, 0);
    totals.replaceChildren(el('span', '', t('diff.fileCount', { n: files.length })), el('span', 'plus', `+${add}`), el('span', '', ' '), el('span', 'minus', `−${del}`));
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
    if (data.untrackedCount !== undefined) $('untracked-label').textContent = t('diff.untrackedToggle', { n: data.untrackedCount });
    if (data.untrackedTruncated) statusEl.textContent = t('diff.untrackedTruncated');
    renderTree(files);
    if (files.length === 0) filesEl.appendChild(el('p', 'diff-empty', t('diff.noChanges')));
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
    nav.appendChild(navButton(t('diff.commitList'), ''));
    nav.appendChild(navButton(t('diff.prev'), idx > 0 ? entries[idx - 1].id : null));
    nav.appendChild(navButton(t('diff.next'), idx >= 0 && idx < entries.length - 1 ? entries[idx + 1].id : null));
    if (idx >= 0) nav.appendChild(el('span', 'meta', `${idx + 1} / ${entries.length}`));
    box.appendChild(nav);
    box.appendChild(el('h2', 'commit-subject', commit.id === 'WORKTREE' ? t('diff.uncommitted') : commit.subject));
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
      filesEl.appendChild(el('p', 'diff-empty', t('diff.noCommits')));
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
        li.appendChild(el('div', 'meta', t('diff.worktreeNote')));
      }
      list.appendChild(li);
    }
    filesEl.appendChild(list);
  };

  const render = () => {
    updateTabs();
    updateReviewBar();
    composer = null;
    if (tab === 'commits' && !commitId) return renderCommitList();
    if (tab === 'commits') return data && data.commit ? renderFiles(data.files, commitHeader(data.commit)) : undefined;
    return renderFiles(data.files, null);
  };

  // ---------- 読み込み ----------

  // 読み込み中の操作（比べる元・タブ・コミットの切り替えなど）は捨てずに覚えておく。途中の読み込みは
  // 古い条件の結果なので画面に出さずに打ち切り、終わったら今の条件で読み直す。打ち切らないと、
  // 古い結果の base で選び直した比べる元が上書きされる。
  let loading = false;
  let again = false;
  const load = async () => {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    statusEl.textContent = t('diff.loading');
    try {
      const summary = await api('/api/diff/summary', { base });
      if (again) return;
      if (!summary.isRepo) {
        treeEl.replaceChildren();
        filesEl.replaceChildren(el('p', 'diff-empty', t('diff.notRepo')));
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
      $('branch').textContent = summary.branch || t('diff.noBranch');
      const mergeBaseText = summary.mergeBaseNote === 'noCommits' ? t('diff.mergeBaseNoCommits')
        : summary.mergeBaseNote === 'unrelated' ? t('diff.mergeBaseUnrelated')
          : t('diff.mergeBase', { id: summary.mergeBase });
      $('merge-base').textContent = summary.base ? mergeBaseText : t('diff.noBase');
      const commits = await api('/api/diff/commits', { base });
      if (again) return;
      commitList = commits;
      // 表示中のコミットが範囲から外れた（比べる元を変えた等）ら一覧に戻す。
      if (commitId && !commitEntries().some((c) => c.id === commitId)) {
        commitId = '';
        setUrl();
      }
      const untracked = untrackedBox.checked ? '1' : '0';
      let next = data;
      if (tab === 'files') next = await api('/api/diff', { base, untracked });
      else if (commitId) next = await api('/api/diff/commit', { id: commitId, untracked });
      if (again) return;
      data = next;
      statusEl.textContent = '';
      render();
    } catch (err) {
      if (!again) statusEl.textContent = t('diff.loadFailed', { detail: err.message });
    } finally {
      loading = false;
      if (again) {
        again = false;
        load();
      }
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
      statusEl.textContent = t('diff.noSuchBranch', { name: next });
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
  events.addEventListener('error', () => window.Auth.watch(events));
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    if (ev.type !== 'sessions') return;
    const me = ev.sessions.find((s) => s.id === sessionId);
    if (!me) return;
    if (me.title) document.title = t('diff.docTitleWith', { title: me.title });
    const busy = (s) => s === 'responding' || s === 'permission' || s === 'question';
    if (busy(lastStatus) && !busy(me.status)) {
      // 書きかけのコメントがあるときは読み直さない（消えるため）。閉じたときに読み直す。
      if (composer && composer.querySelector('textarea').value.trim()) pendingReload = true;
      else load();
    }
    lastStatus = me.status;
    sessionBusy = busy(me.status);
    flushQueue();
  };

  setView(view);
  load();
})();
