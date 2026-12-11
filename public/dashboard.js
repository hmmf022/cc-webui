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

  // 最近使った作業フォルダを新しい順に最大 5 件。ゴミ箱の会話も、フォルダはまた使うことがあるため含める。
  const renderRecentDirs = (all) => {
    const dirs = [];
    for (const s of [...all].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))) {
      if (s.cwd && !dirs.includes(s.cwd)) dirs.push(s.cwd);
      if (dirs.length === 5) break;
    }
    const box = $('recent-dirs');
    box.replaceChildren(box.firstElementChild);
    for (const dir of dirs) {
      const b = el('button', 'candidate', dir);
      b.type = 'button';
      b.addEventListener('click', () => {
        $('new-cwd').value = dir;
        $('new-cwd').focus();
      });
      box.appendChild(b);
    }
    box.hidden = dirs.length === 0;
  };

  // 一覧とゴミ箱は見出しのボタンで切り替える。どちらも同じ一覧（サーバから丸ごと届く）を振り分けて出す。
  const render = (all) => {
    lastSessions = all;
    renderRecentDirs(all);
    const trashed = all.filter((s) => s.trashed);
    const sessions = showTrash ? trashed : all.filter((s) => !s.trashed);
    $('view-active').textContent = t('dash.viewActive', { n: all.length - trashed.length });
    $('view-trash').textContent = t('dash.viewTrash', { n: trashed.length });
    $('view-active').setAttribute('aria-pressed', String(!showTrash));
    $('view-trash').setAttribute('aria-pressed', String(showTrash));
    list.replaceChildren();
    $('empty').hidden = sessions.length > 0;
    $('empty').textContent = showTrash ? t('dash.trashEmpty') : t('dash.empty');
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
      meta.append(el('span', 'state', STATUS_LABELS[s.status] || s.status), el('span', 'time', formatTime(s.updatedAt)), cwd);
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

  const events = new EventSource(`/dashboard-events?t=${encodeURIComponent(token)}`);
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    if (ev.type === 'config') {
      if (!$('new-cwd').value) $('new-cwd').value = ev.defaultDir;
      openFolderEnabled = ev.openFolder === true;
    }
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

  $('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tab = window.open('', '_blank');
    try {
      const { id } = await post('/api/sessions', { cwd: $('new-cwd').value });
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
