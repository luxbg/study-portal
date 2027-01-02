// Board rendering: build a scene once, then apply() replay states to it. Lives on a fixed 1600x900 stage.
import { h, rich, tex, icon } from './dom.js';
import { itemVisible, partVisible, pointedAt, toneOf, cellText } from './replay.js';

export const MIN_PX = 20;
let uid = 0;

export function buildScene(scene, { mediaURL = s => s, onResize } = {}) {
  const reg = [];       // {el, id, keys?, needs?, cells?}
  const layouts = [];   // run once attached (graph, plot need measuring)
  const board = scene.layout === 'board';
  const writes = []; // {el, shown}: things the pen writes, in board order
  // on a board every word is its own box, so writing follows the reading order across wrapped lines
  const put = str => (board ? tokens(str) : rich(str));
  const pen = (el, shown) => { if (board) writes.push({ el, shown, was: false }); return el; };
  const ctx = { scene, reg, layouts, mediaURL, onResize, board, put, pen };
  const slotNames = scene.layout === 'split' || (board && scene.items.some(i => i.slot === 'side')) ? ['main', 'side'] : ['main'];
  const stacks = slotNames.map(() => h('div', { class: 'stack' }));
  for (const item of scene.items) {
    const i = slotNames.length > 1 && item.slot === 'side' ? 1 : 0;
    const el = h('div', { class: `item item-${item.type} off`, dir: 'auto', 'data-id': item.id });
    reg.push({ el, id: item.id });
    (BUILD[item.type] || BUILD.text)(item, el, ctx);
    stacks[i].append(el);
  }
  const bothTables = slotNames.length > 1 && slotNames.every(n => scene.items.some(x => x.type === 'table' && (x.slot || 'main') === n));
  const slots = h('div', { class: `slots ${slotNames.length > 1 ? (board ? 'two' : 'split') : 'single'}${bothTables ? ' even' : ''}` },
    stacks.map(s => h('div', { class: 'slot' }, s)));
  const root = h('div', { class: `scene${board ? ' board-scene' : ''}` }, h('h2', { class: 'scene-title', dir: 'auto' }, rich(scene.title)), slots);

  let scales = stacks.map(() => 1);
  function fit() {
    const boxes = stacks.map(s => [s, s.parentElement.clientWidth, s.parentElement.clientHeight]);
    for (const [s, w] of boxes) { s.style.width = w + 'px'; s.style.transform = 'none'; }
    for (const l of layouts) l();
    scales = boxes.map(([s, w, hgt]) => {
      let k = board ? 1.1 : 1.2;
      for (; k > 0.3; k -= 0.03) {
        s.style.width = w / k + 'px';
        if (s.scrollWidth * k <= w + 1.5 && s.offsetHeight * k <= hgt + 1.5) break;
      }
      return k;
    });
    // side-by-side tableaux, and the two halves of a board, share one scale so they look alike
    if (bothTables || board) scales = scales.map(() => Math.min(...scales));
    boxes.forEach(([s, w, hgt], i) => {
      const k = scales[i];
      s.style.width = w / k + 'px';
      s.style.transform = `translateY(${board ? 0 : Math.max(0, (hgt - s.offsetHeight * k) / 2)}px) scale(${k})`;
    });
    for (const r of reg) if (r.ink) mark(r, r.inked, null);
  }

  /* ---------- the pen ---------- */
  let anims = [], held = false, rate = 1;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const animate = (el, frames, opts, done) => {
    const a = el.animate(frames, opts);
    a.playbackRate = rate;
    if (held) a.pause();
    anims.push(a);
    a.onfinish = () => { anims = anims.filter(x => x !== a); done?.(); };
    return a;
  };
  function settle() {
    for (const a of anims) a.cancel();
    anims = [];
    root.querySelectorAll('.pen').forEach(p => p.remove());
    for (const w of writes) w.el.style.transitionDelay = '';
  }

  // reveals each newly shown piece after the one before it; returns how long the writing takes (ms)
  function write(fresh) {
    const jobs = fresh.map(w => {
      const words = [...w.el.querySelectorAll('.tk')];
      const list = words.length ? words : [w.el];
      const sizes = list.map(t => +t.dataset.n || t.textContent.length + 1);
      const chars = sizes.reduce((a, b) => a + b, 0);
      return { w, list, sizes, chars, ms: Math.min(2200, Math.max(250, chars * 40)) };
    });
    const sum = jobs.reduce((a, j) => a + j.ms, 0);
    const squeeze = Math.min(1, 7000 / (sum || 1));
    const box = root.getBoundingClientRect(), k = box.width / root.offsetWidth || 1;
    const path = [];
    let at = 0;
    for (const { w, list, sizes, chars, ms } of jobs) {
      if (w.el instanceof SVGElement) { w.el.style.transitionDelay = at + 'ms'; at += ms * squeeze; continue; }
      list.forEach((t, i) => {
        const dur = ms * squeeze * sizes[i] / chars;
        const rtl = /[\u0590-\u08ff]/.test(t.textContent);
        const from = rtl ? 'inset(-30% -4% -30% 100%)' : 'inset(-30% 100% -30% -4%)';
        animate(t, [{ clipPath: from }, { clipPath: 'inset(-30% -4% -30% -4%)' }], { delay: at, duration: dur, fill: 'backwards' });
        const r = t.getBoundingClientRect();
        const xs = [(r.left - box.left) / k, (r.right - box.left) / k], y = (r.top + r.height * 0.72 - box.top) / k;
        if (rtl) xs.reverse();
        path.push([at, xs[0], y], [at + dur, xs[1], y]);
        at += dur;
      });
    }
    if (path.length) {
      const nib = h('i', { class: 'pen', 'aria-hidden': 'true' });
      root.append(nib);
      const t0 = path[0][0], span = at - t0 || 1;
      nib.style.transform = `translate(${path[0][1]}px, ${path[0][2]}px)`;
      animate(nib, path.map(([t, x, y]) => ({ transform: `translate(${x}px, ${y}px)`, offset: Math.min(1, Math.max(0, (t - t0) / span)) })),
        { delay: t0, duration: span, fill: 'backwards' }, () => nib.remove());
    }
    return at;
  }

  // underline, circle, tick or cross, drawn by hand over an element; wait = null draws it at once
  function mark(r, tone, wait) {
    r.ink?.remove();
    r.ink = null; r.inked = tone;
    const el = r.el;
    if (!tone || !el.offsetWidth) return;
    const er = el.getBoundingClientRect(), k = er.width / el.offsetWidth || 1;
    const words = [...el.querySelectorAll('.tk')];
    const rows = [];
    for (const t of words.length ? words : [el.querySelector(':scope > table, :scope > .graph, :scope > .plot, :scope > .tex') || el]) {
      const b = t.getBoundingClientRect();
      const x0 = (b.left - er.left) / k, x1 = (b.right - er.left) / k, y0 = (b.top - er.top) / k, y1 = (b.bottom - er.top) / k;
      const row = rows.find(q => (y0 + y1) / 2 > q.y0 && (y0 + y1) / 2 < q.y1);
      if (row) Object.assign(row, { x0: Math.min(row.x0, x0), x1: Math.max(row.x1, x1), y0: Math.min(row.y0, y0), y1: Math.max(row.y1, y1) });
      else rows.push({ x0, x1, y0, y1 });
    }
    const last = rows.at(-1);
    const n = v => v.toFixed(1);
    let paths;
    if (tone === 'focus') paths = rows.map(q => `M${n(q.x0 - 3)},${n(q.y1 + 1)}Q${n((q.x0 + q.x1) / 2)},${n(q.y1 + 6)} ${n(q.x1 + 6)},${n(q.y1 - 2)}`);
    else if (tone === 'box') {
      const x0 = Math.min(...rows.map(q => q.x0)), x1 = Math.max(...rows.map(q => q.x1));
      const cx = (x0 + x1) / 2, cy = (rows[0].y0 + last.y1) / 2, rx = (x1 - x0) / 2 + 22, ry = (last.y1 - rows[0].y0) / 2 + 6;
      // a squarish oval that overshoots its own start, like a quick circle round a result
      const soft = v => Math.sign(v) * Math.abs(v) ** 0.7;
      paths = ['M' + Array.from({ length: 45 }, (_, i) => {
        const a = -2.5 + i / 44 * 6.9, grow = 1 + i / 44 * 0.07;
        return `${n(cx + rx * grow * soft(Math.cos(a)))},${n(cy + ry * grow * soft(Math.sin(a)))}`;
      }).join('L')];
    } else {
      // inside a bar piece: beside it, the mark would sit on the neighbour
      const x = el.classList.contains('bseg') ? Math.max(2, el.clientWidth - 38) : last.x1 + 12, y = (last.y0 + last.y1) / 2;
      paths = tone === 'good' ? [`M${n(x)},${n(y)}l9,10q8,-18 22,-28`] : [`M${n(x)},${n(y - 11)}l22,23`, `M${n(x + 22)},${n(y - 12)}l-22,24`];
    }
    el.classList.add('has-ink');
    r.ink = h('svg:svg', { class: 'ink ink-' + tone, 'aria-hidden': 'true' }, paths.map(d => h('svg:path', { d, pathLength: 1 })));
    el.append(r.ink);
    if (wait == null || calm.matches) return;
    [...r.ink.children].forEach((p, i) => animate(p, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { delay: wait + i * 200, duration: tone === 'box' ? 600 : 350, fill: 'backwards' }));
  }

  function apply(state, instant) {
    if (instant) settle();
    root.classList.toggle('instant', !!instant);
    const marked = [];
    for (const r of reg) {
      const on = r.keys
        ? partVisible(state, r.id, r.keys) && (r.needs || []).every(n => partVisible(state, r.id, [n]))
        : itemVisible(state, r.id);
      r.el.classList.toggle('off', !on);
      const tone = on ? toneOf(state, r.id, r.keys) : '';
      for (const t of ['focus', 'box', 'good', 'bad']) r.el.classList.toggle('tone-' + t, tone === t);
      r.el.classList.toggle('pointed', on && pointedAt(state, r.id, r.keys, r.needs));
      if (board && r.el instanceof HTMLElement && !r.el.matches('.elabel, .key, .region') && (tone !== r.inked || (instant && tone))) marked.push([r, tone]);
      if (r.cell) {
        const [item, row, col] = r.cell;
        const value = String(cellText(state, item, row, col));
        const shown = on ? value : '';
        let spans = [...r.el.firstChild.children];
        for (const sp of spans) {
          const isOn = shown !== '' && sp.dataset.v === shown;
          const newly = isOn && !sp.classList.contains('on');
          sp.classList.toggle('on', isOn);
          sp.classList.toggle('land', newly && !instant && !board);
          sp.setAttribute('aria-hidden', String(!isOn));
        }
        r.el.classList.toggle('empty', shown === '');
      }
    }
    const fresh = writes.filter(w => {
      const on = !w.el.closest('.off') && (!w.shown || w.shown());
      const newly = on && !w.was;
      w.was = on;
      return newly;
    });
    const busy = instant || calm.matches || !fresh.length ? 0 : write(fresh);
    for (const [r, tone] of marked) mark(r, tone, instant ? null : busy);
    if (instant) { void root.offsetWidth; root.classList.remove('instant'); }
  }
  // writing stops with the voice and follows its speed
  function hold(on) { held = on; for (const a of anims) on ? a.pause() : a.play(); }
  function setRate(r) { rate = r; for (const a of anims) a.playbackRate = r; }

  // smallest rendered text on the stage, and whether anything spills out of its slot or its svg
  function check() {
    let minPx = Infinity, overflow = false;
    // an svg cuts off whatever leaves its box, so a tick label can silently lose its minus sign
    const clipped = [...root.querySelectorAll('.plot svg text')].filter(t => {
      const b = t.getBBox(), svg = t.ownerSVGElement;
      return b.x < -0.5 || b.y < -0.5 || b.x + b.width > +svg.getAttribute('width') + 0.5 || b.y + b.height > +svg.getAttribute('height') + 0.5;
    }).map(t => t.textContent);
    stacks.forEach((s, i) => {
      const box = s.parentElement, scale = scales[i];
      if (s.scrollWidth * scale > box.clientWidth + 2 || s.offsetHeight * scale > box.clientHeight + 2) overflow = true;
      for (const el of s.querySelectorAll('*')) {
        if (el instanceof SVGElement && el.closest('.ink')) continue;
        if (el.closest('.katex') || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        minPx = Math.min(minPx, parseFloat(getComputedStyle(el).fontSize) * scale);
      }
    });
    return { sceneId: scene.id, scale: +Math.min(...scales).toFixed(2), minPx: +minPx.toFixed(1), overflow, clipped, ok: !overflow && !clipped.length && minPx >= MIN_PX };
  }

  return { el: root, fit, apply, check, hold, setRate };
}

// words and formulas as separate boxes, so each can be revealed in turn
function tokens(str) {
  return rich(str).flatMap(part => (typeof part === 'string'
    ? part.split(/(\s+)/).filter(Boolean).map(w => (w.trim() ? h('span', { class: 'tk' }, w) : w))
    : [h('span', { class: 'tk', 'data-n': Math.max(2, Math.ceil(part.textContent.length / 3)) }, part)]));
}

const BUILD = {
  text(item, el, { put, pen }) { el.append(pen(h('p', { class: 'txt-' + (item.style || 'normal') }, put(item.text)))); },

  math(item, el, { pen }) { el.append(pen(tex(item.tex, true))); },

  callout(item, el, { put, pen }) {
    const label = { key: 'Key idea', warning: 'Careful', example: 'Example', exam: 'Exam' }[item.tone] || '';
    el.classList.add('callout-' + item.tone);
    el.append(h('div', { class: 'callout-label' }, item.tone === 'exam' && icon('star'), label), pen(h('p', {}, put(item.text))));
  },

  work(item, el, { reg, put, pen }) {
    el.append(...(item.lines || []).map((line, l) => {
      const row = h('div', { class: 'wline', dir: 'auto' }, line.flatMap((seg, s) => {
        const piece = pen(h('span', { class: 'seg', dir: 'auto' }, put(seg)));
        reg.push({ el: piece, id: item.id, keys: [`${l + 1}s${s + 1}`], needs: [String(l + 1)] });
        return [piece, ' '];
      }));
      reg.push({ el: row, id: item.id, keys: [String(l + 1)] });
      return row;
    }));
  },

  bar: buildBar,

  grid(item, el, { reg, put, pen }) {
    const cols = Math.max(...item.rows.map(r => r.length));
    el.append(item.title ? h('div', { class: 'gtitle', dir: 'auto' }, rich(item.title)) : '',
      h('div', { class: 'cells', dir: 'ltr', style: `grid-template-columns:repeat(${cols},max-content)` }, item.rows.map((row, r) => {
        const line = h('div', { class: 'grow' }, row.map((v, c) => {
          const colour = /^#([0-9a-f]{3}){1,2}$/i.test(v);
          const cell = h('span', { class: v === '.' ? 'gcell gap' : 'gcell', style: cellStyle(v), ...(colour && { role: 'img', 'aria-label': 'colour ' + v }) }, colour || v === '.' ? '' : rich(v));
          reg.push({ el: cell, id: item.id, keys: [`${r + 1}s${c + 1}`], needs: [String(r + 1)] });
          return pen(cell);
        }));
        reg.push({ el: line, id: item.id, keys: [String(r + 1)] });
        return line;
      })));
  },

  draw(item, el, { reg, pen }) {
    const at = (name, attrs, ...kids) => h('svg:' + name, attrs, ...kids);
    el.append(at('svg', { class: 'drawing', viewBox: '0 0 100 60', role: 'group', 'aria-label': item.alt || 'drawing' }, item.shapes.map(s => {
      const [a, b, c, d] = s.n;
      let paint = INK[s.color] || (/^#([0-9a-f]{3}){1,2}$/.test(s.color) ? s.color : null);
      const label = (x, y) => (s.label ? at('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'middle', class: paint && s.kind !== 'text' ? 'on-fill' : '' }, s.label) : null);
      if (/^(black|white)$/.test(s.color) && !['rect', 'circle'].includes(s.kind)) paint = null;
      const stroke = { class: 'stroke', ...(paint && { style: `stroke:${paint}` }) };
      let drawn;
      if (s.kind === 'rect') drawn = [at('rect', { x: a, y: b, width: c, height: d, rx: 1, class: 'box', ...(paint && { style: `fill:${paint}` }) }), label(a + c / 2, b + d / 2)];
      else if (s.kind === 'circle') drawn = [at('circle', { cx: a, cy: b, r: c, class: 'box', ...(paint && { style: `fill:${paint}` }) }), label(a, b)];
      else if (s.kind === 'text') drawn = [at('text', { x: a, y: b, 'text-anchor': 'middle', 'dominant-baseline': 'middle', ...(paint && { style: `fill:${paint}` }) }, s.label || '')];
      else {
        const angle = Math.atan2(d - b, c - a), tip = t => `${c - 2.4 * Math.cos(angle + t)},${d - 2.4 * Math.sin(angle + t)}`;
        drawn = [at('line', { x1: a, y1: b, x2: c, y2: d, ...stroke }), s.kind === 'arrow' ? at('path', { d: `M${tip(0.45)}L${c},${d}L${tip(-0.45)}`, ...stroke }) : null, label((a + c) / 2, (b + d) / 2 - 2.5)];
      }
      const g = at('g', { class: 'shape' }, drawn);
      reg.push({ el: g, id: item.id, keys: [s.id] });
      return pen(g);
    })));
  },

  list(item, el, { reg, put, pen }) {
    el.append(h('ol', {}, (item.entries || []).map((e, i) => {
      const li = h('li', { dir: 'auto' }, pen(h('span', {}, put(e))));
      reg.push({ el: li, id: item.id, keys: [String(i + 1)] });
      return li;
    })));
  },

  code(item, el, { reg, pen }) {
    el.append(h('div', { class: 'code-lang' }, item.language || ''), h('ol', { dir: 'ltr' }, (item.lines || []).map((line, i) => {
      const li = h('li', {}, pen(h('code', {}, line || ' ')));
      reg.push({ el: li, id: item.id, keys: [String(i + 1)] });
      return li;
    })));
  },

  table(item, el, { reg, scene, put, pen }) {
    // every value a cell can ever hold is stacked in it, so filling never moves the layout
    const extra = {};
    for (const s of scene.steps) for (const a of s.do || []) {
      if (a.op === 'fill' && a.value != null && a.target.startsWith(item.id + '/')) (extra[a.target.split('/')[1]] ||= []).push(a.value);
    }
    const cell = (tag, r, c, base) => {
      const values = [...new Set([base, ...(extra[`r${r}c${c}`] || [])].map(v => String(v ?? '')))];
      const spans = values.map(v => h('span', { 'data-v': v }, put(v)));
      for (const sp of spans) pen(sp, () => sp.classList.contains('on'));
      const td = h(tag, { dir: 'auto' }, h('div', { class: 'cell' }, spans));
      reg.push({ el: td, id: item.id, keys: [`r${r}c${c}`, `r${r}`, `c${c}`], cell: [item, r, c] });
      return td;
    };
    el.append(h('table', {},
      item.caption ? h('caption', {}, rich(item.caption)) : null,
      h('thead', {}, h('tr', {}, item.columns.map((v, c) => cell('th', 0, c + 1, v)))),
      h('tbody', {}, item.rows.map((row, r) => h('tr', {}, row.map((v, c) => cell('td', r + 1, c + 1, v)))))));
  },

  image(item, el, { reg, mediaURL, onResize }) {
    const img = h('img', { alt: item.alt || '', src: mediaURL(item.src), onload: () => onResize?.(), onerror: () => { img.replaceWith(h('p', { class: 'txt-note' }, 'Picture missing: ' + (item.alt || ''))); onResize?.(); } });
    el.append(h('div', { class: 'imgwrap', dir: 'ltr' }, img, (item.regions || []).map(g => {
      const box = h('div', { class: 'region', style: `left:${+g.x}%;top:${+g.y}%;width:${+g.w}%;height:${+g.h}%` });
      reg.push({ el: box, id: item.id, keys: [g.id] });
      return box;
    })));
  },

  graph: buildGraph,
  plot: buildPlot,
};

const INK = { red: '#e5534b', green: '#3f9d5a', blue: '#3b7dd8', yellow: '#f2c230', orange: '#e8873a', purple: '#9264c9', gray: '#8a8f94', black: '#000', white: '#fff' };
function cellStyle(v) {
  if (/^#([0-9a-f]{3}){1,2}$/i.test(v)) return `background:${v}`;
  if (!/^\d{1,3}$/.test(v) || +v > 255) return '';
  return `background:rgb(${v},${v},${v});color:${+v < 130 ? '#fff' : '#000'}`;
}

/* ---------- bar: one strip per row, cut into named pieces ---------- */
const num = v => String(+(+v).toPrecision(8));
function buildBar(item, el, { reg, layouts, put, pen }) {
  const rows = item.rows || [];
  const range = r => [Math.min(...r.segs.map(s => s.from)), Math.max(...r.segs.map(s => s.to))];
  const same = (a, b) => Math.abs(a - b) < 1e-9;
  // a row that spans exactly one piece of an earlier row is a zoom into it, and gets the full width
  const parent = rows.map((row, i) => {
    const [lo, hi] = range(row);
    for (let p = i - 1; p >= 0; p--) {
      const [a, b] = range(rows[p]);
      const s = rows[p].segs.findIndex(x => same(x.from, lo) && same(x.to, hi));
      if (s >= 0 && hi - lo < b - a - 1e-9) return [p, s];
    }
    return null;
  });
  const all = rows.filter((_, i) => !parent[i]).flatMap(range);
  const whole = [Math.min(...all), Math.max(...all)];
  const scale = i => (parent[i] ? range(rows[i]) : whole);
  const pct = (i, v) => { const [lo, hi] = scale(i); return (v - lo) / (hi - lo || 1) * 100; };

  const built = rows.map((row, i) => {
    const label = pen(h('span', { class: 'blabel', dir: 'auto' }, put(row.label)));
    const strip = h('div', { class: 'strip', dir: 'ltr' });
    row.segs.forEach((seg, s) => {
      const box = pen(h('div', { class: `bseg c${s % 4}`, style: `left:${pct(i, seg.from)}%;width:${pct(i, seg.to) - pct(i, seg.from)}%` },
        h('span', { dir: 'auto' }, rich(seg.label)),
        h('small', { class: 'from' }, num(seg.from)),
        same(seg.to, Math.max(...row.segs.map(x => x.to))) || !row.segs.some(x => same(x.from, seg.to)) ? h('small', { class: 'to' }, num(seg.to)) : null));
      reg.push({ el: box, id: item.id, keys: [`${i + 1}s${s + 1}`], needs: [String(i + 1)] });
      strip.append(box);
    });
    // dashed guides from the piece above down to the ends of its zoomed row
    let zoom = null;
    if (parent[i]) {
      const [p, s] = parent[i], seg = rows[p].segs[s];
      zoom = h('svg:svg', { class: 'zoom', viewBox: '0 0 100 10', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        h('svg:path', { d: `M${pct(p, seg.from)},0L0,10M${pct(p, seg.to)},0L100,10` }));
    }
    const line = h('div', { class: `brow${zoom ? ' zoomed' : ''}` }, label, h('div', { class: 'bcol' }, zoom, strip));
    reg.push({ el: line, id: item.id, keys: [String(i + 1)] });
    return line;
  });
  const wrap = h('div', { class: 'bars' }, built);
  el.append(wrap);
  layouts.push(() => {
    wrap.style.removeProperty('--lw');
    wrap.style.setProperty('--lw', Math.min(260, Math.max(0, ...[...wrap.querySelectorAll('.blabel')].map(x => x.scrollWidth))) + 'px');
    for (const strip of wrap.querySelectorAll('.strip')) {
      // drop a boundary number that would run into the one before it
      let edge = -1e9;
      for (const n of strip.querySelectorAll('small')) {
        n.style.visibility = '';
        const seg = n.parentElement, w = n.offsetWidth;
        const x = n.className === 'from' ? seg.offsetLeft - w / 2 : seg.offsetLeft + seg.offsetWidth - w / 2;
        if (x < edge + 8) n.style.visibility = 'hidden'; else edge = x + w;
      }
    }
  });
}

/* ---------- graph: HTML nodes over SVG edges ---------- */
function buildGraph(item, el, { reg, layouts, pen }) {
  const svg = h('svg:svg', { class: 'edges', 'aria-hidden': 'true' });
  const wrap = h('div', { class: 'graph', dir: 'ltr' }, svg);
  const nodes = new Map();
  for (const n of item.nodes) {
    const shape = n.shape || 'box';
    const label = h('div', { class: 'node-label', dir: 'auto' }, rich(n.label));
    const node = h('div', { class: `node shape-${shape}${n.compartments ? ' classbox' : ''}` });
    if (shape === 'diamond') node.append(h('svg:svg', { class: 'bg', viewBox: '0 0 100 100', preserveAspectRatio: 'none' }, h('svg:polygon', { points: '50,1 99,50 50,99 1,50' })));
    if (shape === 'actor') node.append(h('svg:svg', { class: 'stick', viewBox: '0 0 40 60' }, h('svg:path', { d: 'M20 3a8 8 0 110 16 8 8 0 010-16zM20 19v21M5 27h30M20 40L8 57M20 40l12 17' })));
    node.append(label);
    for (const c of n.compartments || []) node.append(h('ul', {}, c.map(t => h('li', { dir: 'auto' }, rich(t)))));
    nodes.set(n.id, { n, el: node, shape });
    reg.push({ el: node, id: item.id, keys: [n.id] });
    wrap.append(pen(node));
  }
  const edges = item.edges.map(e => {
    const g = h('svg:g', { class: `edge${e.dashed ? ' dashed' : ''}` });
    svg.append(g);
    const labels = ['label', 'fromLabel', 'toLabel'].map(k => e[k] ? h('div', { class: `elabel ${k}`, dir: 'auto' }, rich(e[k])) : null);
    for (const l of labels) if (l) { wrap.append(l); reg.push({ el: l, id: item.id, keys: [e.id], needs: [e.from, e.to] }); }
    reg.push({ el: g, id: item.id, keys: [e.id], needs: [e.from, e.to] });
    pen(g);
    return { e, g, labels };
  });
  el.append(wrap);
  layouts.push(() => layoutGraph(item, el, wrap, svg, nodes, edges));
}

function layoutGraph(item, el, wrap, svg, nodes, edges) {
  const W = el.closest('.stack').clientWidth, H = el.closest('.scene').querySelector('.slot').clientHeight - 20;
  const list = [...nodes.values()];
  for (const o of list) { o.w = o.el.offsetWidth; o.h = o.el.offsetHeight; }
  const PAD = 110;
  const room = Math.max(50, ...edges.map(x => (x.labels[0]?.offsetWidth || 0) + 36));
  const span = k => Math.max(...list.map(o => o.n[k])) - Math.min(...list.map(o => o.n[k])) || 1;
  const sx = span('x'), sy = span('y');
  const x0 = Math.min(...list.map(o => o.n.x)), y0 = Math.min(...list.map(o => o.n.y));
  let kx = (W - 2 * PAD) / sx, ky = Math.min((H - PAD) / sy, kx * 1.2);
  const place = () => list.forEach(o => { o.cx = (o.n.x - x0) * kx; o.cy = (o.n.y - y0) * ky; });
  // spread out until no two nodes are closer than an edge needs
  for (let i = 0; i < 14; i++) {
    place();
    let hx = false, hy = false;
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const p = list[a], q = list[b];
      const gx = Math.abs(p.cx - q.cx) - (p.w + q.w) / 2, gy = Math.abs(p.cy - q.cy) - (p.h + q.h) / 2;
      if (gx < room && gy < 50) Math.abs(p.n.x - q.n.x) * kx > Math.abs(p.n.y - q.n.y) * ky ? (hx = true) : (hy = true);
    }
    if (!hx && !hy) break;
    if (hx) kx *= 1.1;
    if (hy) ky *= 1.1;
  }
  const minX = Math.min(...list.map(o => o.cx - o.w / 2)), maxX = Math.max(...list.map(o => o.cx + o.w / 2));
  const minY = Math.min(...list.map(o => o.cy - o.h / 2)), maxY = Math.max(...list.map(o => o.cy + o.h / 2));
  const M = 40, gw = maxX - minX + 2 * M, gh = maxY - minY + 2 * M;
  for (const o of list) {
    o.cx += M - minX; o.cy += M - minY;
    o.el.style.left = o.cx - o.w / 2 + 'px';
    o.el.style.top = o.cy - o.h / 2 + 'px';
  }
  wrap.style.width = gw + 'px'; wrap.style.height = gh + 'px';
  svg.setAttribute('width', gw); svg.setAttribute('height', gh);
  const boxes = list.map(o => [o.cx - o.w / 2, o.cy - o.h / 2, o.w, o.h]);
  for (const { e, g, labels } of edges) drawEdge(e, g, labels, nodes.get(e.from), nodes.get(e.to), item.edges, boxes);
}

// point where the ray from the node centre toward (tx,ty) leaves its shape
function border(o, tx, ty) {
  const dx = tx - o.cx, dy = ty - o.cy;
  if (!dx && !dy) return [o.cx, o.cy];
  const a = o.w / 2 + 3, b = o.h / 2 + 3;
  const t = o.shape === 'circle' ? 1 / Math.hypot(dx / a, dy / b)
    : o.shape === 'diamond' ? 1 / (Math.abs(dx) / a + Math.abs(dy) / b)
    : Math.min(a / Math.abs(dx || 1e-9), b / Math.abs(dy || 1e-9));
  return [o.cx + dx * t, o.cy + dy * t];
}

function drawEdge(e, g, labels, A, B, all, boxes) {
  if (!A || !B) return;
  let c, p, q;
  if (A === B) {
    p = [A.cx + A.w / 4, A.cy - A.h / 2]; q = [A.cx + A.w / 2, A.cy - A.h / 4];
    c = [A.cx + A.w / 2 + 90, A.cy - A.h / 2 - 90];
  } else {
    // bend only when another edge joins the same two nodes
    const twins = all.filter(o => (o.from === e.from && o.to === e.to) || (o.from === e.to && o.to === e.from));
    let bend = 0;
    if (twins.length > 1) bend = (twins.indexOf(e) - (twins.length - 1) / 2) * 90 * (e.from < e.to ? 1 : -1);
    const len = Math.hypot(B.cx - A.cx, B.cy - A.cy) || 1;
    c = [(A.cx + B.cx) / 2 - (B.cy - A.cy) / len * bend, (A.cy + B.cy) / 2 + (B.cx - A.cx) / len * bend];
    p = border(A, ...c); q = border(B, ...c);
  }
  const at = t => [0, 1].map(i => (1 - t) ** 2 * p[i] + 2 * t * (1 - t) * c[i] + t * t * q[i]);
  const head = e.head || (e.arrow ? 'arrow' : 'none');
  const ux = q[0] - c[0], uy = q[1] - c[1], l = Math.hypot(ux, uy) || 1;
  const u = [ux / l, uy / l], n = [-u[1], u[0]];
  const P = (back, side) => `${q[0] - u[0] * back + n[0] * side},${q[1] - u[1] * back + n[1] * side}`;
  const heads = {
    arrow: ['solid', `M${P(0, 0)}L${P(18, 9)}L${P(18, -9)}Z`, 16],
    triangle: ['hollow', `M${P(0, 0)}L${P(22, 13)}L${P(22, -13)}Z`, 22],
    diamond: ['hollow', `M${P(0, 0)}L${P(15, 9)}L${P(30, 0)}L${P(15, -9)}Z`, 30],
    diamondFilled: ['solid', `M${P(0, 0)}L${P(15, 9)}L${P(30, 0)}L${P(15, -9)}Z`, 30],
    crow: ['open', `M${P(0, 12)}L${P(20, 0)}L${P(0, -12)}M${P(0, 0)}L${P(20, 0)}`, 0],
    none: null,
  }[head];
  const end = heads ? [q[0] - u[0] * heads[2], q[1] - u[1] * heads[2]] : q;
  g.replaceChildren(h('svg:path', { class: 'line', d: `M${p}Q${c} ${end}`, pathLength: e.dashed ? null : 1 }));
  if (heads) g.append(h('svg:path', { class: 'head ' + heads[0], d: heads[1] }));

  const [main, from, to] = labels;
  if (main) {
    const w = main.offsetWidth, ht = main.offsetHeight;
    // slide along the edge until the label sits clear of every node
    const spot = [0.5, 0.4, 0.6, 0.3, 0.7].map(at).find(([x, y]) => boxes.every(([bx, by, bw, bh]) => x + w / 2 < bx || x - w / 2 > bx + bw || y + ht / 2 < by || y - ht / 2 > by + bh)) || at(0.5);
    main.style.left = spot[0] - w / 2 + 'px'; main.style.top = spot[1] - ht / 2 + 'px';
  }
  // multiplicities sit beside their own end
  for (const [lab, end2, other] of [[from, p, q], [to, q, p]]) {
    if (!lab) continue;
    const dx = other[0] - end2[0], dy = other[1] - end2[1], d = Math.hypot(dx, dy) || 1;
    lab.style.left = end2[0] + dx / d * 40 - dy / d * 26 - lab.offsetWidth / 2 + 'px';
    lab.style.top = end2[1] + dy / d * 40 + dx / d * 26 - lab.offsetHeight / 2 + 'px';
  }
}

/* ---------- plot ---------- */
function niceTicks([lo, hi]) {
  const raw = (hi - lo) / 7 || 1, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step / 1e6; v += step) out.push(+v.toPrecision(12));
  return out;
}

// thousands separators and a true minus sign, which is as wide and visible as a plus
const formatTick = v => (v || 0).toLocaleString('en-US', { maximumFractionDigits: 20 }).replace('-', '\u2212');

const ruler = document.createElement('canvas').getContext('2d');
function textWidth(el, str, px, weight = 400) {
  ruler.font = `${weight} ${px}px ${getComputedStyle(el).getPropertyValue('--sans')}`;
  return ruler.measureText(str).width;
}

function buildPlot(item, el, { reg, layouts, pen, board }) {
  const legend = h('div', { class: 'legend' });
  const holder = h('div', { class: 'plot', dir: 'ltr' });
  el.append(legend, holder);
  const series = item.series.map((s, i) => {
    const single = s.kind === 'points' && s.points.length === 1;
    const g = h('svg:g', { class: `series kind-${s.kind} s${i % 5}` });
    reg.push({ el: g, id: item.id, keys: [s.id] });
    pen(g);
    if (!single && s.label) {
      const key = h('span', { class: `key kind-${s.kind} s${i % 5}` }, h('i', {}), h('span', { dir: 'auto' }, rich(s.label)));
      reg.push({ el: key, id: item.id, keys: [s.id] });
      legend.append(key);
    }
    return { s, g, single };
  });
  const clip = 'clip' + (++uid);
  layouts.push(() => {
    const W = Math.min(1200, el.closest('.stack').clientWidth);
    const slotH = el.closest('.scene').querySelector('.slot').clientHeight;
    const others = [...el.parentElement.children].filter(x => x !== el).reduce((a, x) => a + x.offsetHeight + 28, 0);
    const H = board ? Math.max(340, Math.min(440, slotH - others - legend.offsetHeight - 10)) : Math.max(420, Math.min(640, slotH - others - legend.offsetHeight - 10));
    const T = board ? 60 : 46, B = 84;
    const [x0, x1] = item.xRange, [y0, y1] = item.yRange;
    const xTicks = niceTicks(item.xRange), yTicks = niceTicks(item.yRange);
    const widest = ticks => Math.max(0, ...ticks.map(v => textWidth(holder, formatTick(v), board ? 30 : 24)));
    const xWide = widest(xTicks);
    const L = Math.ceil(Math.max(80, widest(yTicks) + 24, xWide / 2 + 4)), R = Math.ceil(Math.max(40, xWide / 2 + 4));
    // wide x numbers: label only every nth grid line so they never run together
    const every = Math.max(1, Math.ceil((xWide + 18) / ((xTicks[1] - xTicks[0]) / (x1 - x0) * (W - L - R) || W)));
    const X = v => L + (v - x0) / (x1 - x0) * (W - L - R);
    const Y = v => H - B - (v - y0) / (y1 - y0) * (H - T - B);
    const text = (x, y, s, attrs) => h('svg:text', { x, y, ...attrs }, String(s).replace(/\$/g, ''));
    const svg = h('svg:svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${item.yLabel} against ${item.xLabel}` },
      h('svg:clipPath', { id: clip }, h('svg:rect', { x: L, y: T, width: W - L - R, height: H - T - B })),
      xTicks.map((v, i) => [h('svg:line', { class: 'grid', x1: X(v), x2: X(v), y1: T, y2: H - B }),
        // count from zero, so zero itself is always labelled
        Math.round(v / (xTicks[1] - xTicks[0] || 1)) % every ? null : text(X(v), H - B + 32, formatTick(v), { class: 'tick', 'text-anchor': 'middle' })]).flat(),
      yTicks.map(v => [h('svg:line', { class: 'grid', x1: L, x2: W - R, y1: Y(v), y2: Y(v) }), text(L - 14, Y(v) + 8, formatTick(v), { class: 'tick', 'text-anchor': 'end' })]).flat(),
      h('svg:path', { class: 'axis', d: `M${L},${T}V${H - B}H${W - R}` }),
      y0 < 0 && y1 > 0 ? h('svg:line', { class: 'axis zero', x1: L, x2: W - R, y1: Y(0), y2: Y(0) }) : null,
      x0 < 0 && x1 > 0 ? h('svg:line', { class: 'axis zero', y1: T, y2: H - B, x1: X(0), x2: X(0) }) : null,
      text(W - R, H - 14, item.xLabel, { class: 'axis-label', 'text-anchor': 'end' }),
      text(14, 32, item.yLabel, { class: 'axis-label' }));
    const bars = series.filter(o => o.s.kind === 'bars');
    // areas first so lines and points draw on top
    for (const o of [...series].sort((a, b) => (b.s.kind === 'area') - (a.s.kind === 'area'))) {
      const { s, g, single } = o;
      const pts = s.points.map(([x, y]) => [X(x), Y(y)]);
      g.replaceChildren();
      if (s.kind === 'area') g.append(h('svg:polygon', { points: pts.join(' '), 'clip-path': `url(#${clip})` }));
      else if (s.kind === 'line') g.append(h('svg:polyline', { points: pts.join(' '), pathLength: 1, 'clip-path': `url(#${clip})` }));
      else if (s.kind === 'bars') {
        const xs = s.points.map(p => p[0]).sort((a, b) => a - b);
        const gap = Math.min(...xs.slice(1).map((v, i) => v - xs[i]), (x1 - x0) / Math.max(2, xs.length));
        const bw = Math.abs(X(gap) - X(0)) * 0.7 / bars.length;
        for (const [x, y] of s.points) g.append(h('svg:rect', { x: X(x) - bw * bars.length / 2 + bw * bars.indexOf(o), y: Math.min(Y(y), Y(Math.max(0, y0))), width: bw, height: Math.abs(Y(y) - Y(Math.max(0, y0))), 'clip-path': `url(#${clip})` }));
      } else for (const [x, y] of pts) g.append(h('svg:circle', { cx: x, cy: y, r: 10 }));
      if (single && s.label) {
        const [x, y] = pts[0], wide = textWidth(holder, s.label.replace(/\$/g, ''), 28, 700) + 8;
        const left = x + 16 + wide > W && x - 16 - wide > 0;
        const at = left ? x - 16 : Math.max(4, Math.min(x + 16, W - wide));
        g.append(text(at, Math.max(30, Math.min(y - 16, H - 10)), s.label, { class: 'point-label', 'text-anchor': left ? 'end' : 'start' }));
      }
      svg.append(g);
    }
    holder.replaceChildren(svg);
  });
}
