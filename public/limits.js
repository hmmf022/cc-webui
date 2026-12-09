// 5 時間枠と週の枠の使用量を上の帯に出す。値はサーバが claude の知らせから受け取ったもの。
// 時刻が進むとリセットを過ぎることがあるため、受け取ったときだけでなく 1 分ごとに描き直す。
(() => {
  const box = document.getElementById('limits');
  let last = null;

  const pad = (n) => String(n).padStart(2, '0');
  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  const clock = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
  const when = (d) => (sameDay(d, new Date()) ? clock(d) : `${d.getMonth() + 1}/${d.getDate()} ${clock(d)}`);

  const part = (label, w) => {
    const span = document.createElement('span');
    span.textContent = `${label} `;
    const value = document.createElement('span');
    if (w.resetsAt * 1000 <= Date.now()) {
      value.textContent = 'リセット済み';
    } else {
      value.textContent = `${Math.round(w.utilization * 100)}%（${when(new Date(w.resetsAt * 1000))} まで）`;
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
    if (fiveHour) box.appendChild(part('5時間', fiveHour));
    if (sevenDay) box.appendChild(part('週', sevenDay));
    if (!last.live) box.appendChild(document.createTextNode(`・${when(new Date(receivedAt))} 時点`));
    box.hidden = !box.childNodes.length;
  };

  window.renderRateLimits = (ev) => {
    last = ev;
    render();
  };
  setInterval(render, 60 * 1000);
})();
