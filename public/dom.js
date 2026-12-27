// Tiny DOM helpers. Untrusted strings only ever become text nodes.
export function h(tag, attrs, ...kids) {
  const el = tag.startsWith('svg:')
    ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4))
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}

// pandoc-style rule, so "$40 and $30" stays text
const TEX = /\$(?!\s)((?:\\.|[^$\\])+?)(?<!\s)\$(?!\d)/g;

export function tex(src, display = false) {
  const el = h('span', { class: 'tex', dir: 'ltr' });
  if (window.katex) window.katex.render(String(src), el, { displayMode: display, throwOnError: false, trust: false, maxExpand: 200, maxSize: 20 });
  else el.textContent = src;
  return el;
}

export function rich(str) {
  const s = String(str ?? '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(TEX)) {
    out.push(s.slice(last, m.index), tex(m[1]));
    last = m.index + m[0].length;
  }
  out.push(s.slice(last));
  return out.filter(x => x !== '');
}

// replaceChildren that keeps keyboard focus and open <details>, matched by data-k
export function swap(box, ...kids) {
  const key = box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const open = [...box.querySelectorAll('details[open] > summary')].map(x => x.dataset.k);
  box.replaceChildren(...kids);
  const find = k => box.querySelector(`[data-k="${CSS.escape(k)}"]`);
  for (const k of open) if (find(k)) find(k).parentElement.open = true;
  if (key) find(key)?.focus({ preventScroll: true });
}

const ICONS = {
  play: 'M7 4.5v15l12-7.5z', pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  prev: 'M6 5h2.5v14H6zM19 5v14l-10-7z', next: 'M15.5 5H18v14h-2.5zM5 5v14l10-7z',
  chapter: 'M4 5v14l8.5-7zM12.5 5v14l6-5V19H21V5h-2.5v5z',
  full: 'M4 9V4h5v2H6v3zM15 4h5v5h-2V6h-3zM18 15h2v5h-5v-2h3zM4 15h2v3h3v2H4z',
  captions: 'M3 5h18v14H3zm2 2v10h14V7zm2 5h5v2H7zm7 0h3v2h-3z',
  parts: 'M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z',
  back: 'M11 5l-7 7 7 7 1.5-1.5L8 13h12v-2H8l4.500-4.500z',
  star: 'M12 2.8l2.800 5.900 6.400.800-4.700 4.400 1.200 6.300L12 17.100l-5.700 3.100 1.200-6.300-4.700-4.400 6.400-.800z',
  theme: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 2v14a7 7 0 010-14z',
};
export const icon = name => h('svg:svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' },
  h('svg:path', { d: ICONS[name], 'fill-rule': 'evenodd' }));
