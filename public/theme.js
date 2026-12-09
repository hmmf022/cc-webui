'use strict';
// 明るい／暗いの切り替え。保存した選択があればそれ、なければ OS の設定に従う。
// 描画前に色を決めないと一瞬違う色で表示されるため、<head> で同期的に読み込む。
(() => {
  const root = document.documentElement;
  const stored = () => {
    // 保存領域が使えない場合（プライベートモード等）も OS の設定では動かす。
    try {
      const s = localStorage.getItem('theme');
      return s === 'dark' || s === 'light' ? s : null;
    } catch (e) {
      return null;
    }
  };
  const apply = () => {
    root.dataset.theme = stored() || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const toggle = document.getElementById('theme-toggle');
    if (toggle) toggle.setAttribute('aria-pressed', String(root.dataset.theme === 'dark'));
  };
  apply();

  document.addEventListener('DOMContentLoaded', () => {
    apply();
    const toggle = document.getElementById('theme-toggle');
    if (!toggle) return;
    toggle.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem('theme', next);
      } catch (e) {
        // 保存できなくても、この画面の切り替えはする。
      }
      root.dataset.theme = next;
      toggle.setAttribute('aria-pressed', String(next === 'dark'));
    });
  });
  // ダッシュボードと会話のタブを並べて使うため、別のタブで切り替えたらこちらも合わせる。
  addEventListener('storage', (e) => {
    if (e.key === 'theme') apply();
  });
})();
