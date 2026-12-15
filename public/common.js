'use strict';
// 合言葉はサーバを起動するたびに変わる。起動時の URL（?t=）で受け取ったら localStorage に移して
// アドレス欄から消し、以後のタブはそれを使う。合わなくなったら貼り直してもらう。
(() => {
  const KEY = 'codexWebuiToken';
  const params = new URLSearchParams(location.search);
  if (params.has('t')) {
    localStorage.setItem(KEY, params.get('t'));
    params.delete('t');
    const q = params.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }
  const token = () => localStorage.getItem(KEY) || '';

  const askToken = () => {
    const input = window.prompt('サーバ起動時に表示された URL（または ?t= の値）を貼ってください');
    if (!input) return;
    let value = input.trim();
    try {
      value = new URL(value).searchParams.get('t') || value;
    } catch (e) {
      // URL でなければ合言葉そのものとして扱う。
    }
    localStorage.setItem(KEY, value);
    location.reload();
  };

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { 'X-WebUI-Token': token(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 403) {
      askToken();
      throw new Error('bad token');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  const formatTime = (ms) => new Date(ms).toLocaleString();

  window.WebUI = { api, token, formatTime };
})();
