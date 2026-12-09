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

  const part = (label, w) => {
    const span = document.createElement('span');
    span.textContent = `${label} `;
    const value = document.createElement('span');
    if (w.resetsAt * 1000 <= Date.now()) {
      value.textContent = t('limits.reset');
    } else {
      value.textContent = t('limits.until', { pct: Math.round(w.utilization * 100), time: when(new Date(w.resetsAt * 1000)) });
      if (w.status === 'rejected') value.className = 'over';
      else if (w.status && w.status !== 'allowed') value.className = 'near';
    }
    span.appendChild(value);
    return span;
  };

  const render = () => {
    if (!last || !last.limits) return;
    const { fiveHour, sevenDay, receivedAt } = last.limits;
    box.replaceChildren();
    if (fiveHour) box.appendChild(part(t('limits.fiveHour'), fiveHour));
    if (sevenDay) box.appendChild(part(t('limits.week'), sevenDay));
    if (!last.live) box.appendChild(document.createTextNode(t('limits.asOf', { time: when(new Date(receivedAt)) })));
    box.hidden = !box.childNodes.length;
  };

  window.renderRateLimits = (ev) => {
    last = ev;
    render();
  };
  setInterval(render, 60 * 1000);
})();
