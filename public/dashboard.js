'use strict';
(() => {
  const { api, formatTime } = window.WebUI;
  const list = document.getElementById('sessions');
  const empty = document.getElementById('empty');
  const form = document.getElementById('new-form');
  const cwdInput = document.getElementById('new-cwd');
  const newError = document.getElementById('new-error');

  cwdInput.value = localStorage.getItem('codexWebuiLastCwd') || '';

  function render(sessions) {
    list.replaceChildren();
    empty.hidden = sessions.length > 0;
    for (const s of sessions) {
      const li = document.createElement('li');
      const info = document.createElement('div');
      info.className = 'info';
      const a = document.createElement('a');
      a.href = `/chat?id=${encodeURIComponent(s.id)}`;
      a.textContent = s.title || '（まだ発言なし）';
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = `${s.cwd} · ${formatTime(s.updatedAt)}`;
      info.append(a, sub);

      const badge = document.createElement('span');
      badge.className = s.running ? 'badge running' : 'badge';
      badge.textContent = s.running ? '返答中' : '待機';

      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '削除';
      del.addEventListener('click', async () => {
        if (!window.confirm(`「${a.textContent}」を一覧から消しますか？（codex 側の記録は残ります）`)) return;
        await api('DELETE', `/api/sessions/${s.id}`);
        refresh();
      });
      li.append(info, badge, del);
      list.appendChild(li);
    }
  }

  async function refresh() {
    try {
      const { sessions } = await api('GET', '/api/sessions');
      render(sessions);
    } catch (e) {
      // 合言葉の入れ直し中などは次の更新で出し直す。
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    newError.hidden = true;
    try {
      const s = await api('POST', '/api/sessions', { cwd: cwdInput.value });
      localStorage.setItem('codexWebuiLastCwd', cwdInput.value);
      location.href = `/chat?id=${encodeURIComponent(s.id)}`;
    } catch (err) {
      newError.textContent = err.message;
      newError.hidden = false;
    }
  });

  refresh();
  setInterval(refresh, 3000);
})();
