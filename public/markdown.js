// Claude の返答でよく使う Markdown だけを DOM に変換する。
// 依存を入れない方針のため自前で書く。innerHTML は使わず要素を組み立てるので、
// 入力に HTML が混ざっても文字として表示されるだけで実行されない。
(() => {
  const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
  const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
  const QUOTE = /^\s*>\s?(.*)$/;
  const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const SAFE_URL = /^https?:\/\//i;

  const el = (tag, className) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  };

  const link = (href, label) => {
    const a = el('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    return a;
  };

  // 閉じ記号が見つからない場合は記号ごと文字として扱う（崩れても内容は欠けない）。
  function appendInline(parent, text) {
    let buffer = '';
    const flush = () => {
      if (buffer) parent.appendChild(document.createTextNode(buffer));
      buffer = '';
    };
    let i = 0;
    while (i < text.length) {
      const rest = text.slice(i);
      const ch = text[i];

      if (ch === '\\' && i + 1 < text.length && /[\\`*_~[\]()#>|-]/.test(text[i + 1])) {
        buffer += text[i + 1];
        i += 2;
        continue;
      }

      if (ch === '`') {
        const ticks = rest.match(/^`+/)[0];
        const end = text.indexOf(ticks, i + ticks.length);
        if (end !== -1) {
          flush();
          const code = el('code');
          code.textContent = text.slice(i + ticks.length, end).replace(/^ (.*) $/, '$1');
          parent.appendChild(code);
          i = end + ticks.length;
          continue;
        }
        buffer += ticks;
        i += ticks.length;
        continue;
      }

      const pair = rest.startsWith('**') ? ['**', 'strong'] : rest.startsWith('~~') ? ['~~', 'del'] : null;
      if (pair) {
        const end = text.indexOf(pair[0], i + 2);
        if (end > i + 2) {
          flush();
          const node = el(pair[1]);
          appendInline(node, text.slice(i + 2, end));
          parent.appendChild(node);
          i = end + 2;
          continue;
        }
      }

      // `_` は snake_case を壊すため強調として扱わない。`*` も前後が空白なら掛け算などとみなす。
      if (ch === '*' && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== '*') {
        const end = text.indexOf('*', i + 1);
        if (end > i + 1 && text[end - 1] !== ' ') {
          flush();
          const em = el('em');
          appendInline(em, text.slice(i + 1, end));
          parent.appendChild(em);
          i = end + 1;
          continue;
        }
      }

      if (ch === '[') {
        // Wikipedia の URL などに出る 1 段の括弧は URL の一部として扱う。
        const m = rest.match(/^\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/);
        if (m) {
          flush();
          if (SAFE_URL.test(m[2])) parent.appendChild(link(m[2], m[1]));
          else parent.appendChild(document.createTextNode(m[1]));
          i += m[0].length;
          continue;
        }
      }

      if ((ch === 'h' || ch === 'H') && (i === 0 || !/[\w/]/.test(text[i - 1]))) {
        const m = rest.match(/^https?:\/\/[^\s<>"'`）」』、。]+/i);
        if (m) {
          const url = m[0].replace(/[.,;:!?)\]]+$/, '');
          flush();
          parent.appendChild(link(url, url));
          i += url.length;
          continue;
        }
      }

      buffer += ch;
      i += 1;
    }
    flush();
  }

  const splitRow = (line) => {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = [];
    let cell = '';
    let inCode = false;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') {
        cell += '|';
        i += 1;
      } else if (s[i] === '`') {
        inCode = !inCode;
        cell += '`';
      } else if (s[i] === '|' && !inCode) {
        cells.push(cell.trim());
        cell = '';
      } else {
        cell += s[i];
      }
    }
    cells.push(cell.trim());
    return cells;
  };

  function renderTable(lines) {
    const header = splitRow(lines[0]);
    const aligns = splitRow(lines[1]).map((c) => {
      if (c.startsWith(':') && c.endsWith(':')) return 'center';
      if (c.endsWith(':')) return 'right';
      return '';
    });
    const wrap = el('div', 'md-table-wrap');
    const table = el('table');
    const thead = el('thead');
    const headRow = el('tr');
    header.forEach((text, idx) => {
      const th = el('th');
      if (aligns[idx]) th.style.textAlign = aligns[idx];
      appendInline(th, text);
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = el('tbody');
    for (const line of lines.slice(2)) {
      const tr = el('tr');
      const cells = splitRow(line);
      header.forEach((_, idx) => {
        const td = el('td');
        if (aligns[idx]) td.style.textAlign = aligns[idx];
        appendInline(td, cells[idx] || '');
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  // インデント幅で入れ子を判定する。各階層の { indent, list } をスタックに積む。
  function renderList(lines) {
    const root = document.createDocumentFragment();
    const stack = [];
    let lastItem = null;
    for (const line of lines) {
      const m = line.match(LIST_ITEM);
      if (!m) {
        if (lastItem && line.trim() !== '') {
          lastItem.appendChild(el('br'));
          appendInline(lastItem, line.trim());
        }
        continue;
      }
      const indent = m[1].replace(/\t/g, '    ').length;
      const ordered = /\d/.test(m[2]);
      while (stack.length && stack[stack.length - 1].indent > indent) stack.pop();
      let top = stack[stack.length - 1];
      if (!top || indent > top.indent || top.ordered !== ordered) {
        let container;
        if (top && indent === top.indent) {
          // 同じ階層で番号付き/なしが切り替わった。兄弟として同じ親に新しいリストを置く。
          container = top.container;
          stack.pop();
        } else {
          container = top ? lastItem : root;
        }
        const list = el(ordered ? 'ol' : 'ul');
        if (ordered) {
          const start = parseInt(m[2], 10);
          if (start !== 1) list.start = start;
        }
        container.appendChild(list);
        top = { indent, ordered, list, container };
        stack.push(top);
      }
      const li = el('li');
      appendInline(li, m[3]);
      top.list.appendChild(li);
      lastItem = li;
    }
    return root;
  }

  function renderBlocks(text) {
    const fragment = document.createDocumentFragment();
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      if (line.trim() === '') {
        i += 1;
        continue;
      }

      const fence = line.match(FENCE);
      if (fence) {
        const close = new RegExp(`^\\s*${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`);
        const body = [];
        i += 1;
        while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
        i += 1;
        const pre = el('pre', 'md-code');
        const code = el('code');
        if (fence[2]) code.dataset.lang = fence[2];
        code.textContent = body.join('\n');
        pre.appendChild(code);
        fragment.appendChild(pre);
        continue;
      }

      const heading = line.match(HEADING);
      if (heading) {
        const h = el(`h${heading[1].length}`);
        appendInline(h, heading[2]);
        fragment.appendChild(h);
        i += 1;
        continue;
      }

      if (HR.test(line)) {
        fragment.appendChild(el('hr'));
        i += 1;
        continue;
      }

      if (QUOTE.test(line)) {
        const body = [];
        while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].match(QUOTE)[1]);
        const quote = el('blockquote');
        quote.appendChild(renderBlocks(body.join('\n')));
        fragment.appendChild(quote);
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const body = [line, lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') body.push(lines[i++]);
        fragment.appendChild(renderTable(body));
        continue;
      }

      if (LIST_ITEM.test(line)) {
        const body = [];
        while (i < lines.length) {
          const current = lines[i];
          if (LIST_ITEM.test(current) || (current.trim() !== '' && /^\s+/.test(current) && !FENCE.test(current))) {
            body.push(current);
            i += 1;
          } else if (current.trim() === '' && i + 1 < lines.length && (LIST_ITEM.test(lines[i + 1]) || /^\s+\S/.test(lines[i + 1]))) {
            i += 1;
          } else {
            break;
          }
        }
        fragment.appendChild(renderList(body));
        continue;
      }

      // 段落内の改行は Markdown 本来なら空白に畳まれるが、日本語の文に空白が入るため改行のまま残す。
      const p = el('p');
      let first = true;
      while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines, i)) {
        if (!first) p.appendChild(el('br'));
        appendInline(p, lines[i]);
        first = false;
        i += 1;
      }
      if (first) {
        // どのブロックにも当たらず進めなかった行。無限ループを避けるため 1 行の段落にする。
        appendInline(p, lines[i]);
        i += 1;
      }
      fragment.appendChild(p);
    }
    return fragment;
  }

  function startsBlock(lines, i) {
    const line = lines[i];
    return FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || LIST_ITEM.test(line)
      || (line.includes('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]) && lines[i + 1].includes('-'));
  }

  window.renderMarkdown = (text) => {
    const container = el('div', 'md');
    container.appendChild(renderBlocks(String(text)));
    return container;
  };
})();
