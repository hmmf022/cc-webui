(() => {
  const { t } = window.I18N;
  window.I18N.apply();
  // claude の出力はすべて textContent で入れる。innerHTML を使うと出力中の HTML が実行されるため。
  const params = new URLSearchParams(location.search);
  const { token } = window.Auth;
  const sessionId = params.get('s') || '';
  const sessionQuery = `s=${encodeURIComponent(sessionId)}`;
  const log = document.getElementById('log');
  const form = document.getElementById('form');
  const input = document.getElementById('input');
  // 補完に出すスラッシュコマンド（サーバが claude に問い合わせた一覧）。
  let commands = [];
  const sendButton = document.getElementById('send');
  const cwdEl = document.getElementById('cwd');
  const sessionNameEl = document.getElementById('session-name');
  const showSessionName = (name) => {
    sessionNameEl.textContent = name || '';
    sessionNameEl.hidden = !name;
  };
  const branchEl = document.getElementById('branch');
  const branchName = document.getElementById('branch-name');
  const footerEl = document.getElementById('footer');
  const infoToggle = document.getElementById('info-toggle');
  const infoSummary = document.getElementById('info-summary');
  const statusEl = document.getElementById('status');
  const pendingEl = document.getElementById('pending');
  const tasksEl = document.getElementById('tasks');
  const contextEl = document.getElementById('context');
  const modelRow = document.getElementById('model-row');
  const modelSelect = document.getElementById('model');
  const effortSelect = document.getElementById('effort');
  const modelText = document.getElementById('model-text');
  const effortText = document.getElementById('effort-text');
  const fileInput = document.getElementById('file-input');
  const favicon = document.getElementById('favicon');
  // 合言葉の入れ直しで他のタブが読み直されても、書きかけの発言が消えないようにする（auth.js）。
  const draftKey = `draft:${sessionId}`;
  input.value = sessionStorage.getItem(draftKey) || '';
  sessionStorage.removeItem(draftKey);
  // 送信待ちの発言（下の hold）も書きかけとして残す。接続が一瞬切れたときの読み直しで消えないようにするため。添付は残せない。
  window.addEventListener('beforeunload', () => {
    const text = [...held.map((h) => h.text), input.value].filter((s) => s !== '').join('\n');
    if (text) sessionStorage.setItem(draftKey, text);
  });
  // 差分は会話と並べて見るため別のタブで開く。開いた先から元の画面は触らせない。
  document.getElementById('open-diff').addEventListener('click', () => {
    const tab = window.open(`/diff?s=${encodeURIComponent(sessionId)}`, '_blank', 'noopener');
    if (tab) tab.opener = null;
  });

  // ターンの終わりの行に置く「ここから分岐」。分岐した会話は、ダッシュボードから開くときと同じく別のタブで開く。
  // ポップアップブロックを避けるため、クリック直後に同期で空タブを開いてから URL を入れる。
  let lastReplyUuid = null;
  // 分岐した直後でまだ何も送っていない会話は、Claude Code の会話記録がなく分岐元にできない。
  // 写したターンにもボタンを出さず、自分で送ったあとのターンから出す（他のタブで送った分は開き直すと出る）。
  let canFork = true;
  const forkButton = (uuid) => {
    const button = el('button', 'plain small fork', t('chat.fork'));
    button.type = 'button';
    button.addEventListener('click', async () => {
      const tab = window.open('', '_blank');
      let detail = '';
      try {
        const res = await fetch(`/api/sessions/fork?${sessionQuery}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
          body: JSON.stringify({ at: uuid }),
        });
        if (res.ok) {
          const url = `/chat?s=${encodeURIComponent((await res.json()).id)}`;
          if (tab) {
            tab.opener = null;
            tab.location.href = url;
          } else {
            location.href = url;
          }
          return;
        }
        detail = `${res.status} ${await res.text()}`;
      } catch (e) {
        detail = e.message;
      }
      if (tab) tab.close();
      append(el('div', 'entry error-line', t('chat.forkFailed', { detail })));
    });
    return button;
  };

  const openFolderButton = document.getElementById('open-folder');
  // relative を渡すと、そのファイルを選んだ状態でフォルダを開く。
  const openFolder = async (relative) => {
    const res = await fetch(`/api/open-folder?${sessionQuery}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
      body: JSON.stringify(relative === undefined ? {} : { path: relative }),
    });
    if (!res.ok) {
      append(el('div', 'entry error-line', t('chat.openFolderFailed', { detail: `${res.status} ${await res.text()}` })));
    }
  };
  openFolderButton.addEventListener('click', () => openFolder());

  // ツールの実行と結果は既定で隠す。見たいときだけヘッダのボタンで出す（選択はブラウザに残す）。
  const toolsButton = document.getElementById('toggle-tools');
  const showTools = (on) => {
    document.body.classList.toggle('show-tools', on);
    toolsButton.setAttribute('aria-pressed', String(on));
  };
  showTools(localStorage.getItem('showTools') === '1');
  toolsButton.addEventListener('click', () => {
    const on = !document.body.classList.contains('show-tools');
    localStorage.setItem('showTools', on ? '1' : '0');
    showTools(on);
  });

  // 発言一覧。開くたびに会話欄に並んでいる自分の発言から作り、押すとその発言まで飛ぶ。
  // 最近の発言から探すことが多いため、開いたときは一覧の末尾を見せる。
  const tocButton = document.getElementById('open-toc');
  const tocEl = document.getElementById('toc');
  const tocTime = (iso) => (iso === '' ? '' : new Date(iso).toLocaleString(window.I18N.locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
  const closeToc = () => {
    tocEl.hidden = true;
    tocButton.setAttribute('aria-expanded', 'false');
  };
  const jumpTo = (wrap) => {
    wrap.scrollIntoView({ block: 'start' });
    // 飛んだ先がどれか分かるよう、少しのあいだ目印を付ける。
    wrap.classList.remove('toc-target');
    void wrap.offsetWidth;
    wrap.classList.add('toc-target');
  };
  const openToc = () => {
    const wraps = [...log.querySelectorAll('.entry.user')];
    tocEl.replaceChildren(...(wraps.length === 0 ? [el('div', 'toc-empty', t('chat.tocEmpty'))] : wraps.map((wrap) => {
      const item = el('button', 'toc-item');
      item.type = 'button';
      item.title = wrap.dataset.summary;
      item.append(el('span', 'toc-text', wrap.dataset.summary), el('span', 'toc-time', tocTime(wrap.dataset.ts)));
      item.addEventListener('click', () => {
        closeToc();
        jumpTo(wrap);
      });
      return item;
    })));
    tocEl.hidden = false;
    tocButton.setAttribute('aria-expanded', 'true');
    tocEl.scrollTop = tocEl.scrollHeight;
    const last = tocEl.querySelector('.toc-item:last-child');
    if (last) last.focus({ preventScroll: true });
  };
  tocButton.addEventListener('click', () => (tocEl.hidden ? openToc() : closeToc()));
  document.addEventListener('click', (e) => {
    if (!tocEl.hidden && !tocEl.contains(e.target) && !tocButton.contains(e.target)) closeToc();
  });

  const toolNames = new Map();
  const permissionCards = new Map();
  // 応答中に送って、claude に渡すのを待っている発言（下の hold を参照）。
  let held = [];
  let flushing = false;
  // カードで拒否した操作は permission_denied も届くため、赤字の重複表示を避ける。
  const toolUseIdsAskedByCard = new Set();
  let busy = false;
  let helloSeen = false;
  // claude が止まっている状態。発言すればサーバが起こし直すので、送信は止めない。
  let stopped = false;
  let sessionTitle = '';
  let sessionCwd = '';
  let fileToken = '';
  let openFolderEnabled = false;
  // Write/Edit で書かれた HTML と、Write で作られた Markdown。結果が成功で返ってきたら埋め込む。tool_use_id → パス。
  const pendingHtmlWrites = new Map();
  const HTML_PATH = /^[^\s`'"<>|]+\.(html?|md|markdown)$/i;
  const MARKDOWN_FILE = /\.(md|markdown)$/i;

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
    if (openFolderEnabled) {
      const reveal = el('button', 'report-close', t('report.reveal'));
      reveal.type = 'button';
      reveal.title = t('report.revealTitle');
      reveal.addEventListener('click', () => openFolder(relative));
      head.appendChild(reveal);
    }
    head.appendChild(close);
    card.appendChild(head);
    // Markdown は返答と同じ整形器で組み立てる（スクリプトは動かないので iframe で隔離しなくてよい）。
    if (MARKDOWN_FILE.test(relative)) {
      const body = el('div', 'report-md');
      card.appendChild(body);
      fetch(url)
        .then(async (res) => {
          if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
          body.appendChild(window.renderMarkdown(await res.text()));
        })
        .catch((err) => body.appendChild(el('div', 'error-line', t('report.loadFailed', { detail: err.message }))));
      return card;
    }
    const frameWrap = el('div', 'report-frame');
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = url;
    frameWrap.appendChild(frame);
    card.appendChild(frameWrap);
    return card;
  };

  // 発言に添えたファイル。作業フォルダの .cc-webui/uploads/ にあるので、ファイル配信から出す。
  const attachmentList = (list) => {
    const box = el('div', 'attachments');
    for (const a of list) {
      const link = el('a', `attachment ${a.kind === 'image' ? 'image' : 'file'}`);
      link.href = fileUrl(a.path);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = a.path;
      if (a.kind === 'image') {
        const img = document.createElement('img');
        img.src = link.href;
        img.alt = a.name;
        img.loading = 'lazy';
        link.appendChild(img);
      } else {
        link.textContent = `📄 ${a.name}`;
      }
      box.appendChild(link);
    }
    return box;
  };

  // 作業フォルダの中を指していそうなパスを、相対パスにして返す。斜線か拡張子があるものをパスとみなし、
  // 末尾の :行番号 と / は落とす。作業フォルダの外（/clear のようなコマンドも含む）と URL は開けないので null。
  const pathTarget = (text) => {
    if (/[\s`'"<>|(){}*]/.test(text) || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
    const p = text.replace(/:\d+(:\d+)?$/, '').replace(/(.)\/+$/, '$1');
    if (!p.includes('/') && !/\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(p)) return null;
    const relative = toRelative(p);
    if (relative === null || relative === '' || relative.startsWith('../') || relative.startsWith('~')) return null;
    return relative;
  };

  // 返答中の `xxx.html` を押すと、その返答の直後に埋め込む。ほかのパスは、ファイルならそれを選んだ状態で、
  // フォルダならそのフォルダをファイルマネージャで開く。
  const linkPaths = (container, entryNode) => {
    const candidates = [];
    for (const code of container.querySelectorAll('code')) {
      if (code.closest('pre, a')) continue;
      const text = code.textContent.trim();
      if (HTML_PATH.test(text)) {
        code.classList.add('html-link');
        code.title = t('report.clickToShow');
        code.addEventListener('click', () => {
          const card = reportCard(text);
          entryNode.after(card);
          card.scrollIntoView({ block: 'nearest' });
        });
        continue;
      }
      if (!openFolderEnabled) continue;
      const relative = pathTarget(text);
      if (relative !== null) candidates.push([code, relative]);
    }
    if (candidates.length > 0) linkOpenable(candidates);
  };

  // 実在しないパスを押せる見た目にしないよう、開けるものだけをサーバに確かめてから印を付ける。
  // 確かめられなければ印を付けない（押しても開けないより、押せない方がよい）。
  const linkOpenable = async (candidates) => {
    try {
      const res = await fetch(`/api/openable-paths?${sessionQuery}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
        body: JSON.stringify({ paths: [...new Set(candidates.map(([, relative]) => relative))] }),
      });
      if (!res.ok) return;
      const openable = new Set((await res.json()).paths);
      for (const [code, relative] of candidates) {
        if (!openable.has(relative)) continue;
        code.classList.add('html-link');
        code.title = t('report.clickToReveal');
        code.addEventListener('click', () => openFolder(relative));
      }
    } catch (e) {
      // 通信が切れたときは印を付けないままにする。
    }
  };
  let interruptRequested = false;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // 応答中の印（スピナーと実行中のツール）。ツールの行を隠していても動いていると分かるよう、会話の末尾に置く。
  const activity = el('div', 'activity');
  const activityText = el('span', 'activity-text');
  activity.append(el('span', 'spinner'), activityText);
  let currentTool = '';

  // 応答中の印が出ていれば、その手前に足す（印を常に末尾に保つ）。
  const append = (node) => {
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.insertBefore(node, activity.parentNode === log ? activity : null);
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
    // 待っているのが質問カードだけなら「回答待ち」と出す。
    const onlyQuestions = permissionCards.size > 0 && [...permissionCards.values()].every((c) => c.classList.contains('question-card'));
    const key = onlyQuestions ? 'chat.statusQuestion'
      : permissionCards.size > 0 ? 'chat.statusPermission'
        : busy ? 'chat.statusResponding'
          : stopped ? 'chat.statusStopped' : '';
    // スマホ幅では短い形（停止中・応答中など）を出す。
    statusEl.replaceChildren(...(key ? [el('span', 'full-only', t(key)), el('span', 'short-only', t(`${key}Short`))] : []));
    // 別のタブで作業していても、タブの題名で許可待ち・応答中に気づけるようにする。
    const prefix = onlyQuestions ? t('chat.titleQuestion') : permissionCards.size > 0 ? t('chat.titlePermission') : busy ? t('chat.titleResponding') : '';
    document.title = `${prefix}${sessionTitle || t('chat.newTitle')} - Claude Code`;
    // タブが細くなって題名が見えなくても気づけるよう、題名の印と同じ場面でタブの印の色も変える。
    const icon = permissionCards.size > 0 ? '/favicon-wait.svg' : busy ? '/favicon-busy.svg' : '/favicon.svg';
    if (favicon.getAttribute('href') !== icon) favicon.setAttribute('href', icon);
    renderActivity();
    lockModelSettings();
    if (held.length > 0 && permissionCards.size === 0) flushHeld();
  };

  // 許可・質問の回答待ちは Claude が止まっているので出さない（カードの方を見てもらう）。
  function renderActivity() {
    if (!busy || permissionCards.size > 0) {
      activity.remove();
      return;
    }
    activityText.textContent = currentTool ? t('chat.activityTool', { tool: currentTool }) : t('chat.activity');
    if (activity.parentNode !== log) append(activity);
  }

  // 動いているバックグラウンド作業（サブエージェント・コマンド）。本体のターンが終わっても動き続けるため、
  // 応答中の印とは別に入力欄の下に出す。会話をさかのぼって読んでいても見えるようにするため。
  // 件数が増えても縦に伸びないよう、2件以上は件数の1行にまとめ、押すと一覧が開く。
  let backgroundTasks = [];
  const tasksDetails = el('details');
  const tasksSummary = el('summary');
  const tasksList = el('div', 'tasks-list');
  tasksDetails.append(tasksSummary, tasksList);

  const taskLabel = (task) => {
    const desc = task.description || '';
    if (task.task_type === 'local_agent') return t('chat.taskAgent', { desc, type: task.subagent_type || 'agent' });
    if (task.task_type === 'local_bash') return t('chat.taskBash', { desc });
    return t('chat.taskOther', { desc });
  };

  const taskLine = (text) => {
    const line = el('div', 'task-line');
    line.append(el('span', 'spinner'), el('span', 'task-text', text));
    return line;
  };

  const setTasks = (tasks) => {
    backgroundTasks = Array.isArray(tasks) ? tasks : [];
    lockModelSettings();
    tasksEl.hidden = backgroundTasks.length === 0;
    if (backgroundTasks.length === 1) {
      tasksEl.replaceChildren(taskLine(taskLabel(backgroundTasks[0])));
    } else if (backgroundTasks.length > 1) {
      tasksSummary.replaceChildren(taskLine(t('chat.taskCount', { n: backgroundTasks.length })));
      tasksList.replaceChildren(...backgroundTasks.map((task) => el('div', 'task-text', taskLabel(task))));
      if (tasksDetails.parentNode !== tasksEl) tasksEl.replaceChildren(tasksDetails);
    } else {
      tasksDetails.open = false;
      tasksEl.replaceChildren();
    }
  };

  // コンテキストの使用量は、本体の最後の発言の入力側の合計（キャッシュ分を含む）。上限はサーバから受け取る。
  // 金額は会話全体の累計。result の total_cost_usd は --resume でも前回までの分を引き継いでいる。
  let contextTokens = null;
  let contextWindow = null;
  let totalCost = null;
  const formatTokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const renderContext = () => {
    const parts = [];
    if (contextTokens !== null) {
      const used = formatTokens(contextTokens);
      parts.push(contextWindow
        ? t('chat.context', { used, total: formatTokens(contextWindow), pct: Math.round((contextTokens / contextWindow) * 100) })
        : t('chat.contextNoTotal', { used }));
    }
    if (totalCost !== null) parts.push(`$${totalCost.toFixed(totalCost < 1 ? 4 : 2)}`);
    contextEl.hidden = parts.length === 0;
    contextEl.textContent = parts.join(t('chat.footerSeparator'));
    renderInfoSummary();
  };
  // スマホ幅では入力欄の下の情報を閉じておき、1行の要約（フォルダ名・モデルと effort・コンテキストの割合）だけを出す。
  // 開け閉めはブラウザに覚えさせる。
  function renderInfoSummary() {
    const parts = [cwdEl.textContent, modelRow.hidden ? '' : `${modelText.textContent} / ${effortText.textContent}`];
    if (contextTokens !== null && contextWindow) parts.push(`${Math.round((contextTokens / contextWindow) * 100)}%`);
    infoSummary.textContent = parts.filter((p) => p !== '').join(t('chat.footerSeparator'));
  }
  const setInfoOpen = (open) => {
    footerEl.classList.toggle('info-open', open);
    infoToggle.setAttribute('aria-expanded', String(open));
  };
  setInfoOpen(localStorage.getItem('footerOpen') === '1');
  infoToggle.addEventListener('click', () => {
    const open = !footerEl.classList.contains('info-open');
    setInfoOpen(open);
    localStorage.setItem('footerOpen', open ? '1' : '0');
  });
  const setContextUsage = (usage) => {
    if (!usage) return;
    contextTokens = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
    renderContext();
  };

  // 会話のモデルと effort。選ぶとサーバに保存し、次の発言で claude が起こし直される。
  // 起こし直すと応答・許可の問い合わせ・バックグラウンドの作業が止まるため、その間は選べなくする。
  let models = { models: [], defaultEfforts: [] };
  let savedSettings = { model: '', effort: '' };
  // 「既定」で動いたときに実際に使われたモデルと、モデルの設定ごとの effort（サーバが応答の記録から覚えている）。
  // 「既定」のときはこれを出し、まだ「既定」で応答していなければ「既定の〜」と出す。
  let seenDefaults = null;
  const knownDefaults = () => {
    if (!seenDefaults) return {};
    const choice = models.models.find((m) => m.resolved === seenDefaults.model);
    return {
      model: seenDefaults.model ? (choice ? choice.name : seenDefaults.model) : '',
      effort: (seenDefaults.efforts && seenDefaults.efforts[savedSettings.model]) || '',
    };
  };
  const defaultLabels = () => {
    const known = knownDefaults();
    return {
      model: known.model ? t('model.defaultWith', { value: known.model }) : t('model.defaultModel'),
      effort: known.effort ? t('model.defaultWith', { value: known.effort }) : t('model.defaultEffort'),
    };
  };
  // 押す前の表示は短くするため、既定の値が分かっていれば「既定（…）」ではなく値だけを出す。
  const showModelText = () => {
    const known = knownDefaults();
    const label = (select) => (select.selectedOptions[0] ? select.selectedOptions[0].textContent : '');
    modelText.textContent = modelSelect.value === '' && known.model ? known.model : label(modelSelect);
    effortText.textContent = effortSelect.value === '' && known.effort ? known.effort : label(effortSelect);
    renderInfoSummary();
  };
  const showModelSettings = () => {
    modelRow.hidden = models.models.length === 0;
    const labels = defaultLabels();
    window.ModelSelect.render(modelSelect, effortSelect, models, labels);
    modelSelect.value = savedSettings.model;
    window.ModelSelect.renderEfforts(modelSelect, effortSelect, models, labels);
    effortSelect.value = savedSettings.effort;
    showModelText();
  };
  function lockModelSettings() {
    const locked = busy || permissionCards.size > 0 || backgroundTasks.length > 0;
    modelSelect.disabled = locked;
    effortSelect.disabled = locked;
    modelRow.title = locked ? t('model.locked') : '';
  }
  const saveModelSettings = async () => {
    let detail = '';
    try {
      const res = await fetch(`/api/model-settings?${sessionQuery}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
        body: JSON.stringify({ model: modelSelect.value, effort: effortSelect.value }),
      });
      if (!res.ok) detail = `${res.status} ${await res.text()}`;
    } catch (e) {
      detail = e.message;
    }
    if (detail) {
      append(el('div', 'entry error-line', t('chat.modelFailed', { detail })));
      showModelSettings();
    }
  };
  modelSelect.addEventListener('change', () => {
    window.ModelSelect.renderEfforts(modelSelect, effortSelect, models, defaultLabels());
    showModelText();
    saveModelSettings();
  });
  effortSelect.addEventListener('change', () => {
    showModelText();
    saveModelSettings();
  });

  const setTool = (summary) => {
    currentTool = summary;
    renderActivity();
  };

  const setBusy = (value) => {
    busy = value;
    if (!busy) currentTool = '';
    updateStatus();
  };

  const answerPermission = async (id, allow, extra = {}) => {
    const card = permissionCards.get(id);
    const controls = card ? [...card.querySelectorAll('button, input, textarea')] : [];
    controls.forEach((b) => { b.disabled = true; });
    const res = await fetch(`/permission?${sessionQuery}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
      body: JSON.stringify({ id, allow, ...extra }),
    });
    if (!res.ok) {
      controls.forEach((b) => { b.disabled = false; });
      append(el('div', 'entry error-line', t('chat.answerFailed', { detail: `${res.status} ${await res.text()}` })));
    }
  };

  // Claude からの質問（AskUserQuestion）。選択肢を押して選び、全問に答えると送れる。
  // 複数選択は「, 」でつなぐ（ターミナルと同じ形。Claude にはそのまま届く）。
  const questionCard = (ev) => {
    const card = entry('permission question-card', t('ask.title'));
    const chosen = ev.input.questions.map(() => new Set());
    const others = [];
    const submit = el('button', 'allow', t('ask.submit'));
    const answerOf = (i) => {
      const other = others[i].value.trim();
      if (other) return other;
      return ev.input.questions[i].options.filter((o) => chosen[i].has(o.label)).map((o) => o.label).join(', ');
    };
    const refresh = () => { submit.disabled = ev.input.questions.some((_, i) => !answerOf(i)); };
    ev.input.questions.forEach((q, i) => {
      const box = el('div', 'question');
      if (q.header) box.appendChild(el('div', 'question-header', q.header));
      box.appendChild(el('div', 'question-text', q.question));
      if (q.multiSelect) box.appendChild(el('div', 'question-hint', t('ask.multi')));
      const opts = el('div', 'question-options');
      for (const o of q.options || []) {
        const b = el('button', 'question-option');
        b.type = 'button';
        b.appendChild(el('span', 'option-label', o.label));
        if (o.description) b.appendChild(el('span', 'option-desc', o.description));
        b.addEventListener('click', () => {
          if (q.multiSelect) {
            if (chosen[i].has(o.label)) chosen[i].delete(o.label);
            else chosen[i].add(o.label);
          } else {
            chosen[i].clear();
            chosen[i].add(o.label);
          }
          for (const other of opts.children) other.classList.toggle('chosen', chosen[i].has(other.firstChild.textContent));
          refresh();
        });
        opts.appendChild(b);
      }
      box.appendChild(opts);
      const other = el('input', 'question-other');
      other.type = 'text';
      other.placeholder = t('ask.other');
      other.addEventListener('input', refresh);
      others.push(other);
      box.appendChild(other);
      card.appendChild(box);
    });
    const actions = el('div', 'permission-actions');
    const skip = el('button', 'reject', t('ask.skip'));
    submit.type = 'button';
    skip.type = 'button';
    submit.addEventListener('click', () => {
      const answers = {};
      ev.input.questions.forEach((q, i) => { answers[q.question] = answerOf(i); });
      answerPermission(ev.id, true, { answers });
    });
    skip.addEventListener('click', () => answerPermission(ev.id, false));
    actions.append(submit, skip);
    card.appendChild(actions);
    refresh();
    return card;
  };

  // 計画の承認（ExitPlanMode）。計画は Markdown として整形して出し、直してほしい点を添えて戻せる。
  const planCard = (ev) => {
    const card = entry('permission plan-card', t('plan.title'));
    card.appendChild(window.renderMarkdown(ev.input.plan));
    const actions = el('div', 'permission-actions');
    const approve = el('button', 'allow', t('plan.approve'));
    const revise = el('button', 'reject', t('plan.revise'));
    approve.type = 'button';
    revise.type = 'button';
    approve.addEventListener('click', () => answerPermission(ev.id, true));
    revise.addEventListener('click', () => {
      const box = el('div', 'plan-feedback');
      const text = el('textarea');
      text.rows = 3;
      text.placeholder = t('plan.feedbackPlaceholder');
      const send = el('button', 'reject', t('plan.sendBack'));
      const cancel = el('button', 'plain', t('plan.cancel'));
      send.type = 'button';
      cancel.type = 'button';
      const refresh = () => { send.disabled = !text.value.trim(); };
      text.addEventListener('input', refresh);
      send.addEventListener('click', () => answerPermission(ev.id, false, { feedback: text.value.trim() }));
      cancel.addEventListener('click', () => { box.remove(); actions.hidden = false; });
      const row = el('div', 'permission-actions');
      row.append(send, cancel);
      box.append(text, row);
      actions.hidden = true;
      actions.after(box);
      refresh();
      text.focus();
      box.scrollIntoView({ block: 'nearest' });
    });
    actions.append(approve, revise);
    card.appendChild(actions);
    return card;
  };

  const isPlan = (ev) => ev.tool_name === 'ExitPlanMode' && ev.input && typeof ev.input.plan === 'string';

  const isQuestion = (ev) => ev.tool_name === 'AskUserQuestion' && ev.input && Array.isArray(ev.input.questions)
    && ev.input.questions.every((q) => q && typeof q.question === 'string' && Array.isArray(q.options));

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

  // セッション同士のメッセージ。返信の宛先は接続先の文字列（uds:…）になるため、
  // 以前そこから届いたメッセージで分かった名前に置き換えて出す。
  const peerNames = new Map();
  const peerLabel = (to) => peerNames.get(to) || (/^[a-z]+:/i.test(to) ? t('peer.unknown') : to);
  const peerCard = (cls, label, body) => {
    const wrap = entry(`peer ${cls}`, label);
    wrap.appendChild(el('div', 'text', body));
    return wrap;
  };

  const handlers = {
    webui_peer(ev) {
      if (ev.from && ev.name) peerNames.set(ev.from, ev.name);
      append(peerCard('peer-in', t('peer.from', { name: ev.name || t('peer.unknown') }), ev.body));
    },
    webui_commands(ev) {
      commands = Array.isArray(ev.commands) ? ev.commands : [];
    },
    webui_hello(ev) {
      // 接続が一瞬切れるとブラウザが自動で繋ぎ直し、サーバは会話全体を送り直す。そのまま足すと二重に並ぶ。
      // 画面と内部の状態を消して描き直すと消し漏れで表示がずれるため、読み込み直す（書きかけは beforeunload で残る）。
      if (helloSeen) {
        events.close();
        location.reload();
        return;
      }
      helloSeen = true;
      // フォルダ名（パスの最後）だけを出す。全体は title で見られる。
      cwdEl.textContent = ev.cwd.replace(/\/+$/, '').split('/').pop() || ev.cwd;
      cwdEl.title = ev.cwd;
      showSessionName(ev.name);
      renderInfoSummary();
      sessionCwd = ev.cwd;
      openFolderEnabled = ev.openFolder === true;
      openFolderButton.hidden = !openFolderEnabled;
      fileToken = ev.fileToken || '';
      sessionTitle = ev.title || '';
      stopped = !ev.running;
      canFork = ev.canFork !== false;
      if (ev.contextWindow) contextWindow = ev.contextWindow;
      commands = Array.isArray(ev.commands) ? ev.commands : [];
      models = { models: Array.isArray(ev.models) ? ev.models : [], defaultEfforts: Array.isArray(ev.defaultEfforts) ? ev.defaultEfforts : [] };
      savedSettings = { model: ev.model || '', effort: ev.effort || '' };
      seenDefaults = ev.seenDefaults || null;
      showModelSettings();
      renderContext();
      updateStatus();
    },
    models(ev) {
      models = { models: ev.models, defaultEfforts: ev.defaultEfforts };
      showModelSettings();
    },
    // 別のタブで選び直したときも、選択欄を揃える。
    webui_model_settings(ev) {
      savedSettings = { model: ev.model, effort: ev.effort };
      showModelSettings();
    },
    webui_branch(ev) {
      branchName.textContent = ev.branch;
      branchEl.hidden = !ev.branch;
    },
    webui_seen_defaults(ev) {
      seenDefaults = ev.seenDefaults;
      showModelSettings();
    },
    webui_model_switched(ev) {
      append(el('div', 'entry system', t('chat.modelSwitched', { model: ev.name || t('model.default'), effort: ev.effort || t('model.default') })));
    },
    webui_state(ev) {
      stopped = !ev.running;
      setTasks(ev.tasks);
      setBusy(ev.responding);
    },
    webui_notice(ev) {
      // 文言はサーバではなく画面の言語で出すため、種類（key）で受け取る。
      const text = ev.key === 'noTranscript' ? t('chat.noticeNoTranscript') : t('chat.noticeTranscriptError', { detail: ev.detail });
      append(el('div', 'entry error-line', text));
    },
    webui_user(ev) {
      const files = Array.isArray(ev.attachments) ? ev.attachments : [];
      if (!sessionTitle) sessionTitle = (ev.text.trim().split('\n')[0] || (files[0] ? files[0].name : '')).slice(0, 80);
      const wrap = entry('user', t('chat.you'));
      // 発言一覧に出す1行と時刻。
      wrap.dataset.summary = ev.text.split('\n').map((s) => s.trim()).find((s) => s !== '') || files.map((f) => f.name).join(', ');
      wrap.dataset.ts = ev.ts || '';
      if (ev.text.trim() !== '') wrap.appendChild(el('div', 'text', ev.text));
      if (files.length) wrap.appendChild(attachmentList(files));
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
      } else if (ev.subtype === 'compact_boundary') {
        // 圧縮した直後は次の発言まで usage が来ないため、圧縮後のトークン数で使用量を書き換える。
        const meta = ev.compact_metadata || {};
        const known = Number.isFinite(meta.pre_tokens) && Number.isFinite(meta.post_tokens);
        append(el('div', 'entry system', known
          ? t('chat.compacted', { pre: formatTokens(meta.pre_tokens), post: formatTokens(meta.post_tokens) })
          : t('chat.compactedNoTokens')));
        if (Number.isFinite(meta.post_tokens)) {
          contextTokens = meta.post_tokens;
          renderContext();
        }
      } else if (ev.subtype === 'background_tasks_changed') {
        setTasks(ev.tasks);
      } else if (ev.subtype === 'session_title_changed') {
        showSessionName(ev.title);
      } else if (ev.subtype === 'permission_denied' && !toolUseIdsAskedByCard.has(ev.tool_use_id)) {
        append(el('div', 'entry error-line', t('chat.blocked', { tool: ev.tool_name, reason: ev.decision_reason || ev.message || '' })));
      }
    },
    webui_permission(ev) {
      if (ev.tool_use_id) toolUseIdsAskedByCard.add(ev.tool_use_id);
      if (isQuestion(ev) || isPlan(ev)) {
        const card = isPlan(ev) ? planCard(ev) : questionCard(ev);
        permissionCards.set(ev.id, card);
        append(card);
        updateStatus();
        return;
      }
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
      if (card.classList.contains('question-card')) {
        // 答えたあとは選択肢の代わりに「質問の見出し → 答え」を残す。
        for (const box of card.querySelectorAll('.question-options, .question-other, .question-hint')) box.remove();
        if (ev.decision === 'allow' && ev.answers) {
          for (const box of card.querySelectorAll('.question')) {
            const q = box.querySelector('.question-text').textContent;
            box.appendChild(el('div', 'question-answer', `→ ${ev.answers[q] ?? ''}`));
          }
          actions.replaceChildren(el('span', 'permission-result allow', t('ask.answered')));
        } else {
          actions.replaceChildren(el('span', `permission-result ${ev.decision}`, ev.decision === 'deny' ? t('ask.skipped') : labels[ev.decision] || ev.decision));
        }
      } else if (card.classList.contains('plan-card')) {
        for (const box of card.querySelectorAll('.plan-feedback')) box.remove();
        actions.hidden = false;
        const label = ev.decision === 'allow' ? t('plan.approved') : ev.decision === 'deny' ? t('plan.sentBack') : labels[ev.decision] || ev.decision;
        actions.replaceChildren(el('span', `permission-result ${ev.decision}`, label));
        if (ev.feedback) actions.after(el('div', 'plan-feedback-sent', ev.feedback));
      } else {
        actions.replaceChildren(el('span', `permission-result ${ev.decision}`, labels[ev.decision] || ev.decision));
      }
      card.classList.add('answered');
      updateStatus();
    },
    assistant(ev) {
      setContextUsage(ev.message.usage);
      if (ev.uuid) lastReplyUuid = ev.uuid;
      for (const block of ev.message.content || []) {
        if (block.type === 'text' && block.text.trim() !== '') {
          const wrap = entry('assistant', 'Claude');
          const md = window.renderMarkdown(block.text);
          linkPaths(md, wrap);
          wrap.appendChild(md);
          append(wrap);
        } else if (block.type === 'tool_use') {
          toolNames.set(block.id, block.name);
          const sent = block.input || {};
          if (block.name === 'SendMessage' && typeof sent.to === 'string' && typeof sent.message === 'string') {
            append(peerCard('peer-out', t('peer.to', { name: peerLabel(sent.to) }), sent.message));
            continue;
          }
          const target = block.input && block.input.file_path;
          // Markdown は README や docs の書き換えのたびに挟まらないよう新規作成（Write）だけにし、
          // Claude のメモリなど作業フォルダの外のファイルは黙って出さない。
          if (typeof target === 'string') {
            const html = (block.name === 'Write' || block.name === 'Edit') && /\.html?$/i.test(target);
            const markdown = block.name === 'Write' && MARKDOWN_FILE.test(target) && toRelative(target) !== null;
            if (html || markdown) pendingHtmlWrites.set(block.id, target);
          }
          const wrap = entry('tool');
          wrap.appendChild(collapsible(`${summarizeInput(block.name, block.input)}`, JSON.stringify(block.input, null, 2)));
          append(wrap);
          setTool(summarizeInput(block.name, block.input));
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
        setTool('');
        const htmlPath = pendingHtmlWrites.get(block.tool_use_id);
        if (htmlPath) {
          pendingHtmlWrites.delete(block.tool_use_id);
          if (!block.is_error) append(reportCard(htmlPath));
        }
      }
    },
    result(ev) {
      const seconds = ev.duration_ms ? (ev.duration_ms / 1000).toFixed(1) : '-';
      const label = interruptRequested && ev.subtype === 'error_during_execution' ? t('chat.interrupted') : ev.subtype;
      // claude は API を呼ばないターン（num_turns 0）を流すことがある。サブエージェントの報告が届いた後の
      // 空のターンや /context・/compact で、出す中身がないので行は出さず、状態と合計金額だけ反映する。
      // 中断は num_turns が 0 でも印を出すため success に限る。
      const emptyTurn = ev.subtype === 'success' && ev.num_turns === 0;
      if (!emptyTurn) {
        const line = el('div', 'entry system', `— ${label} / ${seconds}s`);
        // 最後まで終わったターンだけ分岐できる。中断したターンは道具の途中で切れていることがある。
        if (ev.subtype === 'success' && lastReplyUuid && canFork) line.appendChild(forkButton(lastReplyUuid));
        append(line);
      }
      lastReplyUuid = null;
      if (ev.webui_context_window) contextWindow = ev.webui_context_window;
      if (typeof ev.total_cost_usd === 'number') totalCost = ev.total_cost_usd;
      renderContext();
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
      // モデルと effort を変えたための停止は、続けて出る「切り替えました」の行で分かる。
      if (ev.reason === 'settings') {
        // 何も出さない
      } else if (ev.intentional) {
        const key = { shutdown: 'chat.stoppedShutdown', trash: 'chat.stoppedTrash', manual: 'chat.stoppedManual' }[ev.reason] || 'chat.stoppedIdle';
        append(el('div', 'entry system', t(key)));
      } else {
        const reason = ev.error || `code=${ev.code} signal=${ev.signal}`;
        append(el('div', 'entry error-line', t('chat.exited', { reason })));
      }
      setTasks([]);
      setBusy(false);
    },
  };

  const events = new EventSource(`/events?t=${encodeURIComponent(token)}&${sessionQuery}`);
  events.onmessage = (message) => {
    const ev = JSON.parse(message.data);
    if (ev.type === 'limits') return window.renderRateLimits(ev);
    // サブエージェント内の発言とツール結果は本体の会話に並べない。再読み込み時は会話記録の
    // サイドチェーンとして飛ばしているので、応答中の表示もそれに揃える。
    if ((ev.type === 'assistant' || ev.type === 'user') && ev.parent_tool_use_id) return;
    const handler = handlers[ev.type];
    if (handler) handler(ev);
  };
  events.onerror = () => {
    statusEl.textContent = t('conn.lost');
    window.Auth.watch(events);
  };

  // 送る前の添付。サーバの受け取り上限（48MB の JSON）に base64 で収まるよう、合計 30MB までにする。
  const MAX_ATTACH_BYTES = 30 * 1024 * 1024;
  const MAX_ATTACH_FILES = 20;
  let pending = [];
  const renderPending = () => {
    pendingEl.replaceChildren();
    pendingEl.hidden = pending.length === 0;
    for (const p of pending) {
      const item = el('div', 'pending-item');
      if (p.file.type.startsWith('image/')) {
        const img = document.createElement('img');
        img.src = p.url;
        img.alt = p.file.name;
        item.appendChild(img);
      }
      item.appendChild(el('span', 'pending-name', p.file.name));
      const remove = el('button', 'plain pending-remove', '×');
      remove.type = 'button';
      remove.title = t('chat.attachRemove');
      remove.setAttribute('aria-label', t('chat.attachRemove'));
      remove.addEventListener('click', () => {
        URL.revokeObjectURL(p.url);
        pending = pending.filter((x) => x !== p);
        renderPending();
      });
      item.appendChild(remove);
      pendingEl.appendChild(item);
    }
  };
  const addFiles = (files) => {
    for (const file of files) {
      if (pending.length >= MAX_ATTACH_FILES) {
        append(el('div', 'entry error-line', t('chat.attachTooMany', { max: MAX_ATTACH_FILES })));
        break;
      }
      if (pending.reduce((n, p) => n + p.file.size, 0) + file.size > MAX_ATTACH_BYTES) {
        append(el('div', 'entry error-line', t('chat.attachTooLarge', { max: MAX_ATTACH_BYTES / 1024 / 1024 })));
        break;
      }
      pending.push({ file, url: URL.createObjectURL(file) });
    }
    renderPending();
  };
  const toBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  const post = async (text, items) => {
    const files = await Promise.all(items.map(async (p) => ({ name: p.file.name, data: await toBase64(p.file) })));
    return fetch(`/send?${sessionQuery}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WebUI-Token': token },
      body: JSON.stringify({ text, attachments: files }),
    });
  };

  // 応答中の発言は、誤字に気づいたときに取り消せるよう、少し待ってから claude に渡す。
  // 渡した後は claude が作業の区切りで読むか、応答が終わってから次の応答として読む（どちらになるかは claude が決める）。
  // 許可・質問の回答待ちの間は、カードに答えてから渡す。
  const HOLD_MS = 5000;
  // 戻す発言は送った順のまま、入力欄の今の文の前に入れる。
  const restore = (list) => {
    input.value = [...list.map((h) => h.text), input.value].filter((s) => s !== '').join('\n');
    pending = list.flatMap((h) => h.items).concat(pending);
    renderPending();
  };
  const unhold = (h) => {
    if (!held.includes(h)) return;
    clearTimeout(h.timer);
    held = held.filter((x) => x !== h);
    h.node.remove();
    restore([h]);
    input.focus();
  };
  const flushHeld = async () => {
    if (flushing) return;
    flushing = true;
    try {
      while (held.length > 0 && held[0].ready && permissionCards.size === 0) {
        const h = held.shift();
        let detail = '';
        try {
          const res = await post(h.text, h.items);
          if (!res.ok) detail = `${res.status} ${await res.text()}`;
        } catch (e) {
          detail = e.message;
        }
        h.node.remove();
        if (detail) {
          // 後ろの発言だけ先に届くと順序が入れ替わるため、送れなかった発言から後ろを全部戻す。
          const rest = held;
          held = [];
          for (const x of rest) {
            clearTimeout(x.timer);
            x.node.remove();
          }
          restore([h, ...rest]);
          append(el('div', 'entry error-line', t('chat.sendFailed', { detail })));
          break;
        } else {
          canFork = true;
          for (const p of h.items) URL.revokeObjectURL(p.url);
        }
      }
    } finally {
      flushing = false;
    }
  };
  const hold = (text, items) => {
    const h = { text, items, ready: false, node: entry('held', t('chat.you')) };
    if (text.trim() !== '') h.node.appendChild(el('div', 'text', text));
    if (items.length) h.node.appendChild(el('div', 'held-files', items.map((p) => p.file.name).join(', ')));
    const bar = el('div', 'held-bar', t('chat.heldWaiting'));
    const cancel = el('button', 'plain held-cancel', t('chat.heldCancel'));
    cancel.type = 'button';
    cancel.addEventListener('click', () => unhold(h));
    bar.appendChild(cancel);
    h.node.appendChild(bar);
    append(h.node);
    held.push(h);
    input.value = '';
    pending = [];
    renderPending();
    h.timer = setTimeout(() => {
      h.ready = true;
      flushHeld();
    }, HOLD_MS);
  };

  // 送っている最中は入力欄がまだ空にならないため、続けて押された分は受け付けない（同じ発言を二重に送らない）。
  let posting = false;
  const send = async () => {
    const text = input.value;
    if (posting || (text.trim() === '' && pending.length === 0)) return;
    // 応答が終わっても送信待ちが残っている・渡している最中なら、後ろに並べる（先に送った発言より先に届かないようにする）。
    if (busy || held.length > 0 || flushing) {
      if (permissionCards.size === 0) hold(text, pending);
      return;
    }
    setBusy(true);
    const sending = pending;
    let res;
    posting = true;
    try {
      res = await post(text, sending);
    } catch (e) {
      setBusy(false);
      append(el('div', 'entry error-line', t('chat.sendFailed', { detail: e.message })));
      return;
    } finally {
      posting = false;
    }
    if (res.ok) {
      canFork = true;
      input.value = '';
      for (const p of sending) URL.revokeObjectURL(p.url);
      pending = pending.filter((p) => !sending.includes(p));
      renderPending();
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
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
    // 発言一覧が開いていれば、応答を止めずに一覧だけ閉じる。
    if (!tocEl.hidden) {
      e.preventDefault();
      closeToc();
      tocButton.focus();
    } else if (busy) {
      e.preventDefault();
      interrupt();
    }
  });
  document.getElementById('attach').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    addFiles([...fileInput.files]);
    fileInput.value = '';
  });
  input.addEventListener('paste', (e) => {
    const files = e.clipboardData ? [...e.clipboardData.files] : [];
    // Excel などからのコピーは文字と一緒に画像も入るため、文字があるときは文字として貼る。
    if (files.length === 0 || e.clipboardData.getData('text/plain') !== '') return;
    e.preventDefault();
    addFiles(files);
  });
  // 画面のどこに落としても添付にする（既定ではブラウザがファイルを開いて画面を離れる）。
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  });
  // スラッシュコマンドの補完。入力が「/名前」だけで、カーソルが末尾にあるあいだ、候補を入力欄の上に出す。
  // 名前の先頭が一致するものを先に、途中に含むものを後に並べる。
  const slashMenu = document.getElementById('slash-menu');
  let slashItems = [];
  let slashIndex = 0;
  const closeSlashMenu = () => {
    slashMenu.hidden = true;
    slashItems = [];
    input.removeAttribute('aria-activedescendant');
  };
  const highlightSlash = () => {
    [...slashMenu.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === slashIndex)));
    const active = slashMenu.children[slashIndex];
    if (active) {
      active.scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', active.id);
    }
  };
  const acceptSlash = (i) => {
    const command = slashItems[i];
    if (!command) return;
    input.value = `/${command.name} `;
    input.setSelectionRange(input.value.length, input.value.length);
    closeSlashMenu();
    input.focus();
  };
  const updateSlashMenu = () => {
    const m = /^\/(\S*)$/.exec(input.value);
    if (!m || input.selectionStart !== input.value.length || commands.length === 0) return closeSlashMenu();
    const q = m[1].toLowerCase();
    const starts = commands.filter((c) => c.name.toLowerCase().startsWith(q));
    const contains = commands.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q));
    slashItems = [...starts, ...contains];
    if (slashItems.length === 0) return closeSlashMenu();
    slashIndex = 0;
    slashMenu.replaceChildren(...slashItems.map((c, i) => {
      const li = el('li', 'slash-item');
      li.id = `slash-${i}`;
      li.setAttribute('role', 'option');
      const name = el('span', 'slash-name', `/${c.name}`);
      if (c.argumentHint) name.appendChild(el('span', 'slash-hint', ` ${c.argumentHint}`));
      li.append(name, el('span', 'slash-desc', c.description));
      li.title = `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}\n${c.description}`;
      // 押した瞬間に入力欄からフォーカスが外れて候補が閉じないよう、mousedown で受ける。
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        acceptSlash(i);
      });
      return li;
    }));
    slashMenu.hidden = false;
    highlightSlash();
  };
  input.addEventListener('input', updateSlashMenu);
  input.addEventListener('blur', closeSlashMenu);

  input.addEventListener('keydown', (e) => {
    // 候補が出ているあいだは、↑↓ で選び、Enter・Tab で入れ、Esc で閉じる（Esc で応答を止めない）。
    if (!slashMenu.hidden && !e.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        slashIndex = (slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + slashItems.length) % slashItems.length;
        highlightSlash();
        return;
      }
      if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
        e.preventDefault();
        acceptSlash(slashIndex);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSlashMenu();
        return;
      }
    }
    // IME 変換確定の Enter で送信しないよう、Ctrl/Cmd+Enter のみ送信にする。
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      closeSlashMenu();
      send();
    }
  });
})();
