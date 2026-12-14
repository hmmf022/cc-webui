// 5 時間枠と週の枠の使用量を上の帯に出す。値はサーバが claude の知らせから受け取ったもの。
// 時刻が進むとリセットを過ぎることがあるため、受け取ったときだけでなく 1 分ごとに描き直す。
(() => {
  const { t } = window.I18N;
  const box = document.getElementById('limits');
  let last = null;

  const pad = (n) => String(n).padStart(2, '0');
  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  const clock = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
  const { lang, locale } = window.I18N;
  const when = (d) => {
    const today = sameDay(d, new Date());
    if (lang === 'ja') return today ? clock(d) : `${d.getMonth() + 1}/${d.getDate()} ${clock(d)}`;
    const opts = today ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
    return d.toLocaleString(locale, opts);
  };

  const expired = (w) => w.resetsAt * 1000 <= Date.now();
  const level = (w) => {
    if (expired(w)) return '';
    if (w.status === 'rejected') return 'over';
    return w.status && w.status !== 'allowed' ? 'near' : '';
  };

  // リセット時刻は幅を取るため、マウスを乗せたときの title にだけ出す。
  const part = (label, w) => {
    const span = document.createElement('span');
    span.className = 'full-only';
    span.textContent = `${label} `;
    const value = document.createElement('span');
    if (expired(w)) {
      value.textContent = t('limits.reset');
    } else {
      value.textContent = t('limits.pct', { pct: Math.round(w.utilization * 100) });
      span.title = t('limits.resetsAt', { time: when(new Date(w.resetsAt * 1000)) });
    }
    value.className = level(w);
    span.appendChild(value);
    return span;
  };

  // スマホ幅で出す短い形（例: 5h:3% w:8%）。リセットを過ぎた枠は 0% とする。
  const shortPart = (label, w) => {
    const span = document.createElement('span');
    span.className = `short-only ${level(w)}`.trim();
    span.textContent = `${label}:${expired(w) ? 0 : Math.round(w.utilization * 100)}%`;
    return span;
  };

  const render = () => {
    if (!last || !last.limits) return;
    const { fiveHour, sevenDay, receivedAt } = last.limits;
    box.replaceChildren();
    if (fiveHour) box.appendChild(part(t('limits.fiveHour'), fiveHour));
    if (sevenDay) box.appendChild(part(t('limits.week'), sevenDay));
    if (!last.live) {
      const asOf = document.createElement('span');
      asOf.className = 'full-only';
      asOf.textContent = t('limits.asOf', { time: when(new Date(receivedAt)) });
      box.appendChild(asOf);
    }
    if (fiveHour) box.appendChild(shortPart(t('limits.fiveHourShort'), fiveHour));
    if (sevenDay) box.appendChild(shortPart(t('limits.weekShort'), sevenDay));
    box.hidden = !box.childNodes.length;
  };

  window.renderRateLimits = (ev) => {
    last = ev;
    render();
  };
  setInterval(render, 60 * 1000);
})();
