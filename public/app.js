(() => {
  // claude の出力はすべて textContent で入れる。innerHTML を使うと出力中の HTML が実行されるため。
  const token = new URLSearchParams(location.search).get('t') || '';
  const log = document.getElementById('log');
  const form = document.getElementById('form');
  const input = document.getElementById('input');
  const sendButton = document.getElementById('send');
  const cwdEl = document.getElementById('cwd');
  const statusEl = document.getElementById('status');

  const toolNames = new Map();
  let busy = false;
  let exited = false;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const append = (node) => {
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.appendChild(node);
    if (nearBottom) log.scrollTop = log.scrollHeight;
  };

  const entry = (kind, label) => {
    const wrap = el('div', `entry ${kind}`);
    if (label) wrap.appendChild(el('div', 'label', label));
    return wrap;
  };

  const collapsible = (summary, body, isError) => {
    const details = el('details', isError ? 'error' : '');
    details.appendChild(el('summary', '', summary));
    details.appendChild(el('pre', '', body));
    return details;
  };

  const setBusy = (value) => {
    busy = value;
    sendButton.disabled = busy || exited;
    statusEl.textContent = exited ? '終了しました' : busy ? '応答中…' : '';
  };

  const toolResultText = (content) => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
    }
    return JSON.stringify(content, null, 2);
  };

  const summarizeInput = (name, toolInput) => {
    if (!toolInput || typeof toolInput !== 'object') return name;
    const hint = toolInput.command || toolInput.file_path || toolInput.pattern || toolInput.url || toolInput.description || '';
    return hint ? `${name}: ${String(hint).split('\n')[0].slice(0, 120)}` : name;
  };

  const handlers = {
    webui_hello(ev) {
      cwdEl.textContent = ev.cwd;
    },
    webui_user(ev) {
      const wrap = entry('user', 'あなた');
      wrap.appendChild(el('div', 'text', ev.text));
      append(wrap);
      setBusy(true);
    },
    system(ev) {
      if (ev.subtype === 'init' && !log.querySelector('.system.init')) {
        append(el('div', 'entry system init', `model: ${ev.model} / permission: ${ev.permissionMode}`));
      }
    },
    assistant(ev) {
      for (const block of ev.message.content || []) {
        if (block.type === 'text' && block.text.trim() !== '') {
          const wrap = entry('assistant', 'Claude');
          wrap.appendChild(el('div', 'text', block.text));
          append(wrap);
        } else if (block.type === 'tool_use') {
          toolNames.set(block.id, block.name);
          const wrap = entry('tool');
          wrap.appendChild(collapsible(`${summarizeInput(block.name, block.input)}`, JSON.stringify(block.input, null, 2)));
          append(wrap);
        }
      }
    },
    user(ev) {
      const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : [];
      for (const block of content) {
        if (block.type !== 'tool_result') continue;
        const name = toolNames.get(block.tool_use_id) || 'tool';
        const label = block.is_error ? `✖ ${name} の結果（エラー）` : `✔ ${name} の結果`;
        const wrap = entry('tool');
        wrap.appendChild(collapsible(label, toolResultText(block.content), block.is_error));
        append(wrap);
      }
    },
    result(ev) {
      const seconds = ev.duration_ms ? (ev.duration_ms / 1000).toFixed(1) : '-';
      const cost = typeof ev.total_cost_usd === 'number' ? ` / $${ev.total_cost_usd.toFixed(4)}` : '';
      append(el('div', 'entry system', `— ${ev.subtype} / ${seconds}s${cost}`));
      setBusy(false);
    },
    webui_stderr(ev) {
      append(el('div', 'entry error-line', ev.text));
    },
    webui_raw(ev) {
      append(el('div', 'entry system', ev.text));
    },
    webui_exit(ev) {
      exited = true;
      const reason = ev.error || `code=${ev.code} signal=${ev.signal}`;
      append(el('div', 'entry error-line', `claude が終了しました（${reason}）。サーバを再起動してください。`));
      setBusy(false);
    },
  };

  const events = new EventSource(`/events?t=${encodeURIComponent(token)}`);
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    const handler = handlers[ev.type];
    if (handler) handler(ev);
  };
  events.onerror = () => {
    statusEl.textContent = 'サーバとの接続が切れました（再接続中）';
  };

  const send = async () => {
    const text = input.value;
    if (busy || exited || text.trim() === '') return;
    setBusy(true);
    const res = await fetch('/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
      body: JSON.stringify({ text }),
    });
    if (res.ok) {
      input.value = '';
    } else {
      setBusy(false);
      append(el('div', 'entry error-line', `送信に失敗しました: ${res.status} ${await res.text()}`));
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });
  input.addEventListener('keydown', (e) => {
    // IME 変換確定の Enter で送信しないよう、Ctrl/Cmd+Enter のみ送信にする。
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
})();
