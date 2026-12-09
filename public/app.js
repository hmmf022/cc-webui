(() => {
  const { t } = window.I18N;
  window.I18N.apply();
  // claude の出力はすべて textContent で入れる。innerHTML を使うと出力中の HTML が実行されるため。
  const params = new URLSearchParams(location.search);
  const token = params.get('t') || '';
  const sessionId = params.get('s') || '';
  const sessionQuery = `s=${encodeURIComponent(sessionId)}`;
  const log = document.getElementById('log');
  const form = document.getElementById('form');
  const input = document.getElementById('input');
  const sendButton = document.getElementById('send');
  const cwdEl = document.getElementById('cwd');
  const statusEl = document.getElementById('status');
  // 差分は会話と並べて見るため別のタブで開く。合言葉を引き継ぐので、開いた先から元の画面は触らせない。
  document.getElementById('open-diff').addEventListener('click', () => {
    const tab = window.open(`/diff?t=${encodeURIComponent(token)}&s=${encodeURIComponent(sessionId)}`, '_blank', 'noopener');
    if (tab) tab.opener = null;
  });

  const toolNames = new Map();
  const permissionCards = new Map();
  // カードで拒否した操作は permission_denied も届くため、赤字の重複表示を避ける。
  const toolUseIdsAskedByCard = new Set();
  let busy = false;
  // claude が止まっている状態。発言すればサーバが起こし直すので、送信は止めない。
  let stopped = false;
  let sessionTitle = '';
  let sessionCwd = '';
  let fileToken = '';
  // Write/Edit で書かれた HTML。結果が成功で返ってきたら埋め込む。tool_use_id → パス。
  const pendingHtmlWrites = new Map();
  const HTML_PATH = /^[^\s`'"<>|]+\.html?$/i;

  // 作業フォルダの外は配信しないので、相対パスにできないものは null。
  const toRelative = (p) => {
    if (p.startsWith('/')) return p.startsWith(`${sessionCwd}/`) ? p.slice(sessionCwd.length + 1) : null;
    return p.replace(/^\.\//, '');
  };
  const fileUrl = (relative) => `/files/${fileToken}/${encodeURIComponent(sessionId)}/${relative.split('/').map(encodeURIComponent).join('/')}`;

  // 報告内のスクリプトは動かすが、sandbox で別オリジン扱いにして、この画面・合言葉・API に触れさせない。
  const reportCard = (filePath) => {
    const card = el('div', 'entry report');
    const head = el('div', 'report-head');
    head.appendChild(el('span', 'report-path', filePath));
    const relative = toRelative(filePath);
    if (relative === null) {
      card.appendChild(head);
      card.appendChild(el('div', 'error-line', t('report.outside')));
      return card;
    }
    const url = fileUrl(relative);
    const open = el('a', 'report-open', t('report.openTab'));
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    const close = el('button', 'report-close', t('report.close'));
    close.type = 'button';
    close.addEventListener('click', () => card.remove());
    head.appendChild(open);
    head.appendChild(close);
    card.appendChild(head);
    const frameWrap = el('div', 'report-frame');
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = url;
    frameWrap.appendChild(frame);
    card.appendChild(frameWrap);
    return card;
  };

  // 返答中の `xxx.html` を押すと、その返答の直後に埋め込む。
  const linkHtmlPaths = (container, entryNode) => {
    for (const code of container.querySelectorAll('code')) {
      if (code.closest('pre')) continue;
      const text = code.textContent.trim();
      if (!HTML_PATH.test(text)) continue;
      code.classList.add('html-link');
      code.title = t('report.clickToShow');
      code.addEventListener('click', () => {
        const card = reportCard(text);
        entryNode.after(card);
        card.scrollIntoView({ block: 'nearest' });
      });
    }
  };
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
    sendButton.textContent = busy ? t('chat.stop') : t('chat.send');
    sendButton.classList.toggle('stop', busy);
    if (permissionCards.size > 0) statusEl.textContent = t('chat.statusPermission');
    else if (busy) statusEl.textContent = t('chat.statusResponding');
    else statusEl.textContent = stopped ? t('chat.statusStopped') : '';
    // 別のタブで作業していても、タブの題名で許可待ち・応答中に気づけるようにする。
    const prefix = permissionCards.size > 0 ? t('chat.titlePermission') : busy ? t('chat.titleResponding') : '';
    document.title = `${prefix}${sessionTitle || t('chat.newTitle')} - Claude Code`;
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
      append(el('div', 'entry error-line', t('chat.answerFailed', { detail: `${res.status} ${await res.text()}` })));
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
      sessionCwd = ev.cwd;
      fileToken = ev.fileToken || '';
      sessionTitle = ev.title || '';
      stopped = !ev.running;
      updateStatus();
    },
    webui_state(ev) {
      stopped = !ev.running;
      setBusy(ev.responding);
    },
    webui_notice(ev) {
      // 文言はサーバではなく画面の言語で出すため、種類（key）で受け取る。
      const text = ev.key === 'noTranscript' ? t('chat.noticeNoTranscript') : t('chat.noticeTranscriptError', { detail: ev.detail });
      append(el('div', 'entry error-line', text));
    },
    webui_user(ev) {
      if (!sessionTitle) sessionTitle = ev.text.trim().split('\n')[0].slice(0, 80);
      const wrap = entry('user', t('chat.you'));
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
        append(el('div', 'entry error-line', t('chat.blocked', { tool: ev.tool_name, reason: ev.decision_reason || ev.message || '' })));
      }
    },
    webui_permission(ev) {
      if (ev.tool_use_id) toolUseIdsAskedByCard.add(ev.tool_use_id);
      const card = entry('permission', t('perm.title'));
      card.appendChild(el('div', 'permission-title', summarizeInput(ev.tool_name, ev.input)));
      card.appendChild(el('pre', '', JSON.stringify(ev.input, null, 2)));
      const actions = el('div', 'permission-actions');
      const allow = el('button', 'allow', t('perm.allow'));
      const reject = el('button', 'reject', t('perm.deny'));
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
      const labels = { allow: t('perm.allowed'), deny: t('perm.denied'), cancelled: t('perm.cancelled') };
      const actions = card.querySelector('.permission-actions');
      actions.replaceChildren(el('span', `permission-result ${ev.decision}`, labels[ev.decision] || ev.decision));
      card.classList.add('answered');
      updateStatus();
    },
    assistant(ev) {
      for (const block of ev.message.content || []) {
        if (block.type === 'text' && block.text.trim() !== '') {
          const wrap = entry('assistant', 'Claude');
          const md = window.renderMarkdown(block.text);
          linkHtmlPaths(md, wrap);
          wrap.appendChild(md);
          append(wrap);
        } else if (block.type === 'tool_use') {
          toolNames.set(block.id, block.name);
          const target = block.input && block.input.file_path;
          if ((block.name === 'Write' || block.name === 'Edit') && typeof target === 'string' && /\.html?$/i.test(target)) {
            pendingHtmlWrites.set(block.id, target);
          }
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
        const label = block.is_error ? t('tool.resultError', { name }) : t('tool.result', { name });
        const wrap = entry('tool');
        wrap.appendChild(collapsible(label, toolResultText(block.content), block.is_error));
        append(wrap);
        const htmlPath = pendingHtmlWrites.get(block.tool_use_id);
        if (htmlPath) {
          pendingHtmlWrites.delete(block.tool_use_id);
          if (!block.is_error) append(reportCard(htmlPath));
        }
      }
    },
    result(ev) {
      const seconds = ev.duration_ms ? (ev.duration_ms / 1000).toFixed(1) : '-';
      const cost = typeof ev.total_cost_usd === 'number' ? ` / $${ev.total_cost_usd.toFixed(4)}` : '';
      const label = interruptRequested && ev.subtype === 'error_during_execution' ? t('chat.interrupted') : ev.subtype;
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
        append(el('div', 'entry system', ev.reason === 'shutdown' ? t('chat.stoppedShutdown') : t('chat.stoppedIdle')));
      } else {
        const reason = ev.error || `code=${ev.code} signal=${ev.signal}`;
        append(el('div', 'entry error-line', t('chat.exited', { reason })));
      }
      setBusy(false);
    },
  };

  const events = new EventSource(`/events?t=${encodeURIComponent(token)}&${sessionQuery}`);
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    if (ev.type === 'limits') return window.renderRateLimits(ev);
    const handler = handlers[ev.type];
    if (handler) handler(ev);
  };
  events.onerror = () => {
    statusEl.textContent = t('conn.lost');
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
      append(el('div', 'entry error-line', t('chat.sendFailed', { detail: `${res.status} ${await res.text()}` })));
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
      append(el('div', 'entry error-line', t('chat.interruptFailed', { detail: `${res.status} ${await res.text()}` })));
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
