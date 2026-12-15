'use strict';
(() => {
  const { api, token } = window.WebUI;
  const id = new URLSearchParams(location.search).get('id') || '';
  const log = document.getElementById('log');
  const form = document.getElementById('send-form');
  const input = document.getElementById('input');
  const sendButton = document.getElementById('send');
  const stopButton = document.getElementById('stop');
  const working = document.getElementById('working');
  const titleEl = document.getElementById('title');
  const cwdEl = document.getElementById('cwd');
  let progressEl = null;
  let title = '';

  function setTitle(value) {
    title = value || '';
    titleEl.textContent = title || '新しい会話';
    document.title = `${title || '新しい会話'} - Codex`;
  }

  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;

  function div(className, text) {
    const d = document.createElement('div');
    d.className = className;
    if (text !== undefined) d.textContent = text;
    return d;
  }

  function tool(summaryText, body, failed) {
    const d = document.createElement('details');
    d.className = 'tool';
    const s = document.createElement('summary');
    s.textContent = summaryText;
    if (failed) s.classList.add('fail');
    const pre = document.createElement('pre');
    pre.textContent = body;
    d.append(s, pre);
    return d;
  }

  function renderItem(item) {
    switch (item.kind) {
      case 'user': return div('msg-user', item.text);
      case 'agent': {
        const d = div('msg-agent');
        d.appendChild(window.renderMarkdown(item.text));
        return d;
      }
      case 'reasoning': return tool('考えたこと', item.text);
      case 'command': {
        const failed = typeof item.exitCode === 'number' && item.exitCode !== 0;
        return tool(`$ ${item.command}${failed ? `  (exit ${item.exitCode})` : ''}`, item.output || '（出力なし）', failed);
      }
      case 'files': {
        const lines = item.changes.map((c) => `${c.kind || ''} ${c.path || ''}`.trim());
        return tool(`ファイルの変更 ${item.changes.length} 件`, lines.join('\n'));
      }
      case 'notice': return div('msg-notice', item.text);
      case 'error': return div('msg-error', item.text);
      default: return tool('その他', item.text || '');
    }
  }

  function append(item) {
    const stick = atBottom();
    // コマンドの結果が届いたら、そのコマンドの「実行中」の行は役目を終える。
    if (item.kind === 'command') {
      progressEl?.remove();
      progressEl = null;
    }
    log.appendChild(renderItem(item));
    if (progressEl) log.appendChild(progressEl);
    if (stick) log.scrollTop = log.scrollHeight;
  }

  // 実行中のコマンドは完了の項目が来るまで仮の行で見せる。
  function showProgress(item) {
    if (item.type !== 'command_execution') return;
    progressEl?.remove();
    progressEl = div('msg-notice', `実行中: ${item.command}`);
    const stick = atBottom();
    log.appendChild(progressEl);
    if (stick) log.scrollTop = log.scrollHeight;
  }

  function setRunning(value) {
    sendButton.disabled = value;
    stopButton.hidden = !value;
    working.hidden = !value;
    if (!value) {
      progressEl?.remove();
      progressEl = null;
    }
  }

  function connect() {
    const es = new EventSource(`/api/sessions/${encodeURIComponent(id)}/events?t=${encodeURIComponent(token())}`);
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      if (ev.type === 'hello') {
        log.replaceChildren();
        setTitle(ev.session.title);
        cwdEl.textContent = ev.session.cwd;
        for (const item of ev.history) append(item);
        log.scrollTop = log.scrollHeight;
        setRunning(ev.session.running);
      } else if (ev.type === 'item') {
        append(ev.item);
        // サーバは最初の発言の1行目を題にするので、画面も同じ規則で付ける。
        if (ev.item.kind === 'user' && !title) setTitle(ev.item.text.split('\n')[0].slice(0, 80));
      } else if (ev.type === 'progress') {
        showProgress(ev.item);
      } else if (ev.type === 'state') {
        setRunning(ev.running);
      }
    };
    // 合言葉が違うと SSE は 403 で切れる。EventSource は状態コードを見せないため API で確かめて入れ直してもらう。
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) api('GET', '/api/sessions').then(() => setTimeout(connect, 2000), () => {});
    };
  }

  async function send() {
    const text = input.value.trim();
    if (!text || sendButton.disabled) return;
    try {
      await api('POST', `/api/sessions/${encodeURIComponent(id)}/send`, { text });
      input.value = '';
    } catch (e) {
      append({ kind: 'error', text: e.message });
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  });
  stopButton.addEventListener('click', () => api('POST', `/api/sessions/${encodeURIComponent(id)}/stop`).catch(() => {}));

  connect();
})();
