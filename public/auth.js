'use strict';
// 合言葉はサーバを起動するたびに変わる。起動時の URL（?t=）で受け取ったら localStorage に移してアドレス欄から消し、
// 以後のタブはそれを使う。サーバが再起動して合わなくなったら、入力欄を出して入れ直してもらう。
(() => {
  const { t } = window.I18N;
  const KEY = 'webuiToken';

  const params = new URLSearchParams(location.search);
  if (params.has('t')) {
    localStorage.setItem(KEY, params.get('t'));
    params.delete('t');
    const q = params.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }
  const token = localStorage.getItem(KEY) || '';

  // 再起動前のタブが一斉に入力欄を出すため、どれか1つで入れ直したら他のタブも読み直す。
  // 読み直しで書きかけの発言が消えないよう、beforeunload で各画面が退避する（app.js）。
  window.addEventListener('storage', (e) => {
    if (e.key === KEY && e.newValue && e.newValue !== token) location.reload();
  });

  const check = async (value) => {
    const res = await fetch('/auth-check', { headers: { 'X-WebUI-Token': value } });
    return res.status === 204;
  };

  // 起動ログの URL をそのまま貼っても、合言葉だけを貼っても受け付ける。
  const extract = (text) => {
    const trimmed = text.trim();
    try {
      const fromUrl = new URL(trimmed).searchParams.get('t');
      if (fromUrl) return fromUrl;
    } catch (e) {
      // URL でなければ合言葉そのものとして扱う。
    }
    return trimmed;
  };

  let dialog = null;
  const prompt = () => {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.id = 'auth-dialog';
    const form = document.createElement('form');
    const title = document.createElement('h2');
    title.textContent = t('auth.title');
    const desc = document.createElement('p');
    desc.textContent = t('auth.desc');
    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = `${location.origin}/?t=...`;
    const error = document.createElement('p');
    error.className = 'auth-error';
    const button = document.createElement('button');
    button.type = 'submit';
    button.textContent = t('auth.submit');
    form.append(title, desc, input, error, button);
    dialog.appendChild(form);
    // 合言葉なしでは何もできないため、Esc で閉じさせない。
    dialog.addEventListener('cancel', (e) => e.preventDefault());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = extract(input.value);
      if (!value) return;
      error.textContent = '';
      let ok = false;
      try {
        ok = await check(value);
      } catch (err) {
        error.textContent = t('conn.lost');
        return;
      }
      if (!ok) {
        error.textContent = t('auth.wrong');
        return;
      }
      localStorage.setItem(KEY, value);
      location.reload();
    });
    document.body.appendChild(dialog);
    dialog.showModal();
    input.focus();
  };

  // EventSource は 403 などで閉じたとき、通信断と区別できない。閉じたら合言葉を確かめ、合わなければ入力欄を出す。
  const watch = async (events) => {
    if (events.readyState !== EventSource.CLOSED) return;
    try {
      if (!(await check(token))) prompt();
    } catch (e) {
      // サーバに届かないときは、各画面の「接続が切れました」表示のままにする。
    }
  };

  window.Auth = { token, watch };
  if (!token) prompt();
})();
