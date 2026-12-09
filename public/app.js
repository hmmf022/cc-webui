(() => {
  // claude の出力はすべて textContent で入れる。innerHTML を使うと出力中の HTML が実行されるため。
  const params = new URLSearchParams(location.search);
  const token = params.get('t') || '';
  const sessionQuery = `s=${encodeURIComponent(params.get('s') || '')}`;
  const log = document.getElementById('log');
  const form = document.getElementById('form');
  const input = document.getElementById('input');
  const sendButton = document.getElementById('send');
  const cwdEl = document.getElementById('cwd');
  const statusEl = document.getElementById('status');

  const toolNames = new Map();
  const permissionCards = new Map();
  // カードで拒否した操作は permission_denied も届くため、赤字の重複表示を避ける。
  const toolUseIdsAskedByCard = new Set();
  let busy = false;
  // claude が止まっている状態。発言すればサーバが起こし直すので、送信は止めない。
  let stopped = false;
  let sessionTitle = '';
  let interruptRequested = false;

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

  const updateStatus = () => {
    sendButton.disabled = false;
    sendButton.textContent = busy ? '停止' : '送信';
    sendButton.classList.toggle('stop', busy);
    if (permissionCards.size > 0) statusEl.textContent = '許可待ち';
    else if (busy) statusEl.textContent = '応答中…';
    else statusEl.textContent = stopped ? '停止中（次の発言で再開）' : '';
    // 別のタブで作業していても、タブの題名で許可待ち・応答中に気づけるようにする。
    const prefix = permissionCards.size > 0 ? '⚠ 許可待ち｜' : busy ? '● 応答中｜' : '';
    document.title = `${prefix}${sessionTitle || '新しい会話'} - Claude Code`;
  };

  const setBusy = (value) => {
    busy = value;
    updateStatus();
  };

  const answerPermission = async (id, allow) => {
    const card = permissionCards.get(id);
    if (card) card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    const res = await fetch(`/permission?${sessionQuery}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
      body: JSON.stringify({ id, allow }),
    });
    if (!res.ok) {
      if (card) card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      append(el('div', 'entry error-line', `回答の送信に失敗しました: ${res.status} ${await res.text()}`));
    }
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
      sessionTitle = ev.title || '';
      stopped = !ev.running;
      updateStatus();
    },
    webui_state(ev) {
      stopped = !ev.running;
      setBusy(ev.responding);
    },
    webui_notice(ev) {
      append(el('div', 'entry error-line', ev.text));
    },
    webui_user(ev) {
      if (!sessionTitle) sessionTitle = ev.text.trim().split('\n')[0].slice(0, 80);
      const wrap = entry('user', 'あなた');
      wrap.appendChild(el('div', 'text', ev.text));
      append(wrap);
      setBusy(true);
    },
    system(ev) {
      if (ev.subtype === 'init') {
        // バックグラウンド作業の完了通知では、発言なしにターンが始まる。
        stopped = false;
        setBusy(true);
        if (!log.querySelector('.system.init')) {
          append(el('div', 'entry system init', `model: ${ev.model} / permission: ${ev.permissionMode}`));
        }
      } else if (ev.subtype === 'permission_denied' && !toolUseIdsAskedByCard.has(ev.tool_use_id)) {
        append(el('div', 'entry error-line', `⛔ ${ev.tool_name} は止められました: ${ev.decision_reason || ev.message || ''}`));
      }
    },
    webui_permission(ev) {
      if (ev.tool_use_id) toolUseIdsAskedByCard.add(ev.tool_use_id);
      const card = entry('permission', '許可の確認');
      card.appendChild(el('div', 'permission-title', summarizeInput(ev.tool_name, ev.input)));
      card.appendChild(el('pre', '', JSON.stringify(ev.input, null, 2)));
      const actions = el('div', 'permission-actions');
      const allow = el('button', 'allow', '許可');
      const reject = el('button', 'reject', '拒否');
      allow.type = 'button';
      reject.type = 'button';
      allow.addEventListener('click', () => answerPermission(ev.id, true));
      reject.addEventListener('click', () => answerPermission(ev.id, false));
      actions.appendChild(allow);
      actions.appendChild(reject);
      card.appendChild(actions);
      permissionCards.set(ev.id, card);
      append(card);
      updateStatus();
    },
    webui_permission_answered(ev) {
      const card = permissionCards.get(ev.id);
      if (!card) return;
      permissionCards.delete(ev.id);
      const labels = { allow: '許可しました', deny: '拒否しました', cancelled: '取り消されました（中断）' };
      const actions = card.querySelector('.permission-actions');
      actions.replaceChildren(el('span', `permission-result ${ev.decision}`, labels[ev.decision] || ev.decision));
      card.classList.add('answered');
      updateStatus();
    },
    assistant(ev) {
      for (const block of ev.message.content || []) {
        if (block.type === 'text' && block.text.trim() !== '') {
          const wrap = entry('assistant', 'Claude');
          wrap.appendChild(window.renderMarkdown(block.text));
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
      const label = interruptRequested && ev.subtype === 'error_during_execution' ? '中断しました' : ev.subtype;
      append(el('div', 'entry system', `— ${label} / ${seconds}s${cost}`));
      interruptRequested = false;
      setBusy(false);
    },
    webui_interrupt_requested() {
      interruptRequested = true;
    },
    webui_stderr(ev) {
      append(el('div', 'entry error-line', ev.text));
    },
    webui_raw(ev) {
      append(el('div', 'entry system', ev.text));
    },
    webui_exit(ev) {
      stopped = true;
      if (ev.intentional) {
        const why = ev.reason === 'shutdown' ? 'サーバを止めたため' : 'しばらく使われていないため';
        append(el('div', 'entry system', `— ${why} claude を止めました。次の発言で再開します。`));
      } else {
        const reason = ev.error || `code=${ev.code} signal=${ev.signal}`;
        append(el('div', 'entry error-line', `claude が終了しました（${reason}）。次の発言で起こし直します。`));
      }
      setBusy(false);
    },
  };

  const events = new EventSource(`/events?t=${encodeURIComponent(token)}&${sessionQuery}`);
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
    if (busy || text.trim() === '') return;
    setBusy(true);
    const res = await fetch(`/send?${sessionQuery}`, {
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

  const interrupt = async () => {
    if (!busy) return;
    sendButton.disabled = true;
    const res = await fetch(`/interrupt?${sessionQuery}`, {
      method: 'POST',
      headers: { 'X-WebUI-Token': token },
    });
    if (!res.ok) {
      append(el('div', 'entry error-line', `中断に失敗しました: ${res.status} ${await res.text()}`));
    }
    updateStatus();
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) interrupt();
    else send();
  });
  document.addEventListener('keydown', (e) => {
    // 日本語入力の変換中の Esc は変換の取り消しなので、停止に使わない。
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && busy) {
      e.preventDefault();
      interrupt();
    }
  });
  input.addEventListener('keydown', (e) => {
    // IME 変換確定の Enter で送信しないよう、Ctrl/Cmd+Enter のみ送信にする。
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
})();
