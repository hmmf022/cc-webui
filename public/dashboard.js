(() => {
  const { t } = window.I18N;
  window.I18N.apply();
  // 一覧の題名やフォルダ名は会話由来の文字列なので textContent でだけ入れる。
  const { token } = window.Auth;
  const $ = (id) => document.getElementById(id);
  const list = $('sessions');

  const STATUS_LABELS = {
    permission: t('dash.statusPermission'),
    question: t('dash.statusQuestion'),
    responding: t('dash.statusResponding'),
    idle: t('dash.statusIdle'),
    stopped: t('dash.statusStopped'),
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  let openFolderEnabled = false;
  let showTrash = false;
  let lastSessions = [];
  const BUSY = ['responding', 'permission', 'question'];

  const chatUrl = (id) => `/chat?s=${encodeURIComponent(id)}`;

  // ポップアップブロックを避けるため、クリック直後に同期で空タブを開いてから URL を入れる。
  const openChat = (id, preopened) => {
    const tab = preopened || window.open('', '_blank');
    if (tab) {
      tab.opener = null;
      tab.location.href = chatUrl(id);
    } else {
      location.href = chatUrl(id);
    }
  };

  const formatTime = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const actionButton = (label, onClick) => {
    const b = el('button', 'plain small card-action', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };

  const runAction = async (action, id) => {
    try {
      await post(`/api/sessions/${action}`, { id });
    } catch (err) {
      $('status').textContent = t('dash.actionFailed', { detail: err.message });
    }
  };

  // 作業フォルダを最近使った順に重複なく並べる。ゴミ箱の会話のフォルダも、また使うことがあるため含める。
  const recentDirs = (all) => {
    const dirs = [];
    for (const s of [...all].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))) {
      if (s.cwd && !dirs.includes(s.cwd)) dirs.push(s.cwd);
    }
    return dirs;
  };

  // 候補のボタンにはフォルダ名だけを書く（フルパスだと折り返して読みにくい）。同じ名前が並ぶときは、
  // 見分けがつくまで上のフォルダ名を足す。
  const shortDirLabels = (dirs) => {
    const parts = dirs.map((dir) => dir.replace(/\/+$/, '').split('/').filter(Boolean));
    const depth = dirs.map(() => 1);
    const label = (i) => parts[i].slice(-depth[i]).join('/') || dirs[i];
    for (;;) {
      const counts = new Map();
      dirs.forEach((_, i) => counts.set(label(i), (counts.get(label(i)) || 0) + 1));
      const clash = dirs.map((_, i) => i).filter((i) => counts.get(label(i)) > 1 && depth[i] < parts[i].length);
      if (clash.length === 0) return dirs.map((_, i) => label(i));
      for (const i of clash) depth[i]++;
    }
  };

  // 新しい会話の入力欄の下に出す候補（最大 5 件）。
  const renderRecentDirs = (dirs) => {
    const box = $('recent-dirs');
    box.replaceChildren(box.firstElementChild);
    const shown = dirs.slice(0, 5);
    const labels = shortDirLabels(shown);
    shown.forEach((dir, i) => {
      const b = el('button', 'candidate', labels[i]);
      b.type = 'button';
      b.title = dir;
      b.addEventListener('click', () => {
        $('new-cwd').value = dir;
        $('new-cwd').focus();
      });
      box.appendChild(b);
    });
    box.hidden = dirs.length === 0;
  };

  // 一覧の絞り込み。一覧は他のタブの操作でも届き直すため、選択肢が変わったときだけ作り直す
  // （開いている選択欄が閉じないように）。選んでいたフォルダの会話がなくなったら「すべて」に戻す。
  let dirFilter = '';
  let dirFilterKey = null;
  const renderDirFilter = (dirs) => {
    if (dirs.length < 2 || !dirs.includes(dirFilter)) dirFilter = '';
    const select = $('dir-filter');
    const key = dirs.join('\n');
    if (key !== dirFilterKey) {
      dirFilterKey = key;
      const all = el('option', '', t('dash.allFolders'));
      all.value = '';
      select.replaceChildren(all, ...dirs.map((dir) => {
        const option = el('option', '', dir);
        option.value = dir;
        return option;
      }));
    }
    select.value = dirFilter;
    select.hidden = dirs.length < 2;
  };

  // 一覧とゴミ箱は見出しのボタンで切り替える。どちらも同じ一覧（サーバから丸ごと届く）を振り分けて出す。
  const render = (all) => {
    lastSessions = all;
    const dirs = recentDirs(all);
    renderRecentDirs(dirs);
    renderDirFilter(dirs);
    const trashed = all.filter((s) => s.trashed);
    // 件数は絞り込む前の全体のまま出す。
    const sessions = (showTrash ? trashed : all.filter((s) => !s.trashed)).filter((s) => !dirFilter || s.cwd === dirFilter);
    $('view-active').textContent = t('dash.viewActive', { n: all.length - trashed.length });
    $('view-trash').textContent = t('dash.viewTrash', { n: trashed.length });
    $('view-active').setAttribute('aria-pressed', String(!showTrash));
    $('view-trash').setAttribute('aria-pressed', String(showTrash));
    list.replaceChildren();
    $('empty').hidden = sessions.length > 0;
    $('empty').textContent = dirFilter ? t('dash.dirFilterEmpty') : showTrash ? t('dash.trashEmpty') : t('dash.empty');
    // 1 件を「題名」と「状態 · 最終更新 · 作業フォルダ」の 2 行で出す（狭い画面では作業フォルダを 3 行目に下ろす）。
    for (const s of sessions) {
      const item = el('li', `status-${s.status}`);
      const title = el('div', 'session-title');
      const link = el('a', '', s.title || t('dash.noTitle', { id: s.id.slice(0, 8) }));
      link.href = chatUrl(s.id);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      title.appendChild(link);
      if (s.origin === 'added') title.appendChild(el('span', 'badge', t('dash.terminal')));
      if (s.transcriptMissing) {
        const missing = el('span', 'badge missing', t('dash.transcriptMissing'));
        missing.title = t('dash.transcriptMissingTitle');
        title.appendChild(missing);
      }
      const meta = el('div', 'session-meta');
      const cwd = el('span', 'cwd', s.cwd);
      if (openFolderEnabled) {
        const open = el('button', 'plain small open-folder', t('dash.openFolder'));
        open.type = 'button';
        open.title = t('dash.openFolderTitle');
        open.addEventListener('click', async () => {
          try {
            await post(`/api/open-folder?s=${encodeURIComponent(s.id)}`, {});
          } catch (err) {
            $('status').textContent = t('dash.openFolderFailed', { detail: err.message });
          }
        });
        cwd.append(' ', open);
      }
      meta.append(el('span', 'state', STATUS_LABELS[s.status] || s.status), el('span', 'time', formatTime(s.updatedAt)));
      if (s.name) {
        const name = el('span', 'name', s.name);
        name.title = t('session.nameTitle');
        meta.append(name);
      }
      meta.append(cwd);
      const actions = el('div', 'card-actions');
      if (showTrash) {
        actions.append(
          actionButton(t('dash.restore'), () => runAction('restore', s.id)),
          actionButton(t('dash.delete'), () => {
            if (window.confirm(t('dash.deleteConfirm', { title: link.textContent }))) runAction('delete', s.id);
          }),
        );
      } else {
        const trash = actionButton(t('dash.trash'), () => runAction('trash', s.id));
        if (BUSY.includes(s.status)) {
          trash.disabled = true;
          trash.title = t('dash.trashBusy');
        } else if (s.tasks > 0) {
          trash.disabled = true;
          trash.title = t('dash.trashBackground');
        }
        // 止まっている会話には押す意味がないので出さない。
        if (s.status !== 'stopped') {
          const stop = actionButton(t('dash.stop'), () => runAction('stop', s.id));
          stop.title = t('dash.stopTitle');
          if (BUSY.includes(s.status)) {
            stop.disabled = true;
            stop.title = t('dash.stopBusy');
          } else if (s.tasks > 0) {
            stop.disabled = true;
            stop.title = t('dash.stopBackground');
          }
          actions.append(stop);
        }
        actions.append(trash);
      }
      item.append(title, meta, actions);
      list.appendChild(item);
    }
  };

  const post = async (url, body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(text || `${res.status}`);
    return JSON.parse(text);
  };

  // モデルと effort の選択欄。開くたびに「既定」から始める（前の会話の選択を引き継がない）。
  let models = { models: [], defaultEfforts: [] };
  const renderModels = (data) => {
    models = data;
    window.ModelSelect.render($('new-model'), $('new-effort'), models);
  };
  renderModels(models);
  $('new-model').addEventListener('change', () => window.ModelSelect.renderEfforts($('new-model'), $('new-effort'), models));

  const events = new EventSource(`/dashboard-events?t=${encodeURIComponent(token)}`);
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    if (ev.type === 'config') {
      if (!$('new-cwd').value) $('new-cwd').value = ev.defaultDir;
      openFolderEnabled = ev.openFolder === true;
    }
    if (ev.type === 'models') renderModels(ev);
    if (ev.type === 'sessions') render(ev.sessions);
    if (ev.type === 'limits') window.renderRateLimits(ev);
    $('status').textContent = '';
  };
  events.onerror = () => {
    $('status').textContent = t('conn.lost');
    window.Auth.watch(events);
  };

  const switchView = (trash) => {
    showTrash = trash;
    render(lastSessions);
  };
  $('view-active').addEventListener('click', () => switchView(false));
  $('view-trash').addEventListener('click', () => switchView(true));
  $('dir-filter').addEventListener('change', () => {
    dirFilter = $('dir-filter').value;
    render(lastSessions);
  });

  $('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tab = window.open('', '_blank');
    try {
      const { id } = await post('/api/sessions', { cwd: $('new-cwd').value, model: $('new-model').value, effort: $('new-effort').value, name: $('new-name').value });
      $('new-name').value = '';
      openChat(id, tab);
    } catch (err) {
      if (tab) tab.close();
      $('status').textContent = t('dash.createFailed', { detail: err.message });
    }
  });

  let pendingAddId = '';
  const showFolderPicker = (id, candidates) => {
    pendingAddId = id;
    $('add-folder').hidden = false;
    $('add-folder-hint').textContent = candidates.length
      ? t('dash.folderMultiple')
      : t('dash.folderUnknown');
    const box = $('add-candidates');
    box.replaceChildren();
    for (const cwd of candidates) {
      const b = el('button', 'candidate', cwd);
      b.type = 'button';
      b.addEventListener('click', () => addSession(id, cwd));
      box.appendChild(b);
    }
  };

  const addSession = async (id, cwd) => {
    $('add-message').textContent = '';
    try {
      const result = await post('/api/sessions/add', cwd ? { id, cwd } : { id });
      if (result.needsFolder) {
        showFolderPicker(id, result.candidates);
        return;
      }
      $('add-folder').hidden = true;
      $('add-id').value = '';
      $('add-message').textContent = t('dash.added');
    } catch (err) {
      $('add-message').textContent = t('dash.addFailed', { detail: err.message });
    }
  };

  $('add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    $('add-folder').hidden = true;
    addSession($('add-id').value.trim(), null);
  });
  $('add-folder-form').addEventListener('submit', (e) => {
    e.preventDefault();
    addSession(pendingAddId, $('add-cwd').value.trim());
  });
})();
