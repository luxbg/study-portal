// Compact lesson script -> lesson JSON. Pure: no Node imports.
import { tidy, validateLesson } from './lesson.mjs';
import { spokenAt } from '../public/replay.js';

const MARKER = /^(PART|SCENE|TOPIC|SKIP|END|STORY)\b/;
const TONE = { '*': 'focus', '!': 'box', '+': 'good', '-': 'bad', '>': 'point' };
const words = s => s.split(/\s+/).filter(Boolean);
const cells = line => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(x => x.trim());

/** What the voice reads: no symbols, no abbreviations it gets wrong. Cues survive. */
export const speakable = t => t.split(/(\{[^{}]*\})/).map((x, i) => i % 2 ? x : x
  .replace(/\s*(->|→)\s*/g, ' to ').replace(/\be\.g\.,?/g, 'for example,').replace(/\bi\.e\.,?/g, 'that is,')
  .replace(/\betc\b\.?/g, 'and so on').replace(/\bvs\b\.?/g, 'versus').replace(/\bIS\b/g, 'information system').replace(/\bIT\b/g, 'I T')
  .replace(/[$\\`*#|<>{}_^]+/g, ' ').replace(/ {2,}/g, ' ')).join('').trim();

export function pageRanges(spec) {
  return [...String(spec ?? '').matchAll(/(\d+):(\d+)(?:\s*-\s*(\d+))?/g)].map(m => ({ file: `f${m[1]}`, from: +m[2], to: +(m[3] ?? m[2]) }));
}

/** Text -> {parts: [{title, goal, scenes: [raw], done}], skipped}. Safe on a half-received script. */
export function parseScript(text, final = true) {
  const lines = String(text).split('\n');
  if (!final) lines.pop(); // the last line may be half written
  const out = { parts: [], skipped: [], items: [], nothing: [] };
  let part, scene, item, ask;
  const closePart = () => { if (part) part.done = true; if (scene) scene.done = true; part = scene = item = ask = null; };
  for (const raw of lines) {
    const line = raw.trim().replace(/^\*\*|\*\*$/g, '');
    if (!line || line.startsWith('```')) continue;
    let m;
    if (MARKER.test(line)) {
      const [, key] = line.match(MARKER), rest = line.slice(key.length).trim();
      const [a, b] = rest.split(' | ').map(x => x.trim());
      if (key === 'SCENE') {
        if (scene) scene.done = true;
        if (part) part.scenes.push(scene = { title: a || part.title, pages: pageRanges(b), items: [], steps: [] });
        item = ask = null;
        continue;
      }
      closePart();
      if (key === 'PART') out.parts.push(part = { title: a || 'Lesson', goal: b || '', scenes: [], done: false });
      else if (key === 'SKIP') out.skipped.push({ name: a, why: b || 'Not needed for the big picture' });
      continue;
    }
    // the coverage checklist: what the lecture says (ITEM), pages with nothing to teach, what each scene teaches (COVERS)
    if ((m = line.match(/^ITEM\s+(c\d+)\s*\|([^|]*)\|\s*(.*)/))) { out.items.push({ id: m[1], pages: pageRanges(m[2]), text: m[3] }); continue; }
    if ((m = line.match(/^NOTHING\s+([^|]*)/))) { out.nothing.push(...pageRanges(m[1])); continue; }
    if (!part || /^PLAN\b/.test(line)) continue;
    // a part that forgot its first SCENE line
    if (!scene) part.scenes.push(scene = { title: part.title, pages: [], items: [], steps: [] });
    if ((m = line.match(/^COVERS\b(.*)/))) { scene.covers = [...(scene.covers ?? []), ...(m[1].match(/c\d+/g) ?? [])]; continue; }
    if ((m = line.match(/^FIXES\s+(\S+)/))) { scene.fixes = m[1]; continue; }
    (scene.src ||= []).push(line);
    if (line === 'RIGHT') { scene.right = true; item = ask = null; }
    else if ((m = line.match(/^SAY\s+(.*)/))) {
      // the stage directions belong on their own line, never in the voice
      const say = m[1].replace(/\s*\bPAUSE\b\.?\s*$/, '').replace(/\bPAUSE\b\.?\s*/g, '').replace(/(^|[.?!}]\s*)TRY\b\s*:?\s*(\w)/g, (_, b, c) => b + c.toUpperCase());
      scene.steps.push({ say, ...(/\bPAUSE\b\.?\s*$/.test(m[1]) && { pause: true }) });
      ask = null; item = null;
    }
    else if (/^PAUSE\b/.test(line)) { if (scene.steps.length) scene.steps.at(-1).pause = true; }
    else if ((m = line.match(/^TRY\s+(.*)/))) {
      let step = scene.steps.at(-1);
      if (!step || step.ask || step.exam) scene.steps.push(step = { say: m[1] });
      step.ask = { kind: 'try', question: m[1], options: [], why: '' };
      ask = item = null;
    }
    else if ((m = line.match(/^ASK\s+(choice|reveal)\s*:?\s*(.*)/i))) {
      let step = scene.steps.at(-1);
      if (!step || step.ask || step.exam) scene.steps.push(step = { say: m[2] });
      ask = step.ask = { kind: m[1].toLowerCase(), question: m[2], options: [], why: '' };
      item = null;
    } else if ((m = line.match(/^EXAM\s+(q\d+)\s*([a-eA-E])?\b\s*(?:\|\s*(.*))?/))) {
      scene.steps.push({ say: m[3] || 'Here is a question.', exam: ask = { id: m[1], letter: m[2]?.toLowerCase(), why: '' } });
      item = null;
    } else if ((m = line.match(/^WHY\s+(.*)/)) && ask) ask.why = m[1];
    else if (ask?.options && (m = line.match(/^([*-])\s+(.*)/))) {
      if (m[1] === '*') ask.correct = ask.options.length;
      ask.options.push(m[2]);
    } else if ((m = line.match(/^(table|list|graph|plot|code|math|callout|text|work|bar|grid|draw)\s+([A-Za-z]\w*)\s*(\w+)?\s*:\s*(.*)/))) {
      const [, type, id, style, rest] = m;
      scene.items.push(item = { type, id, style, rest, lines: [], slot: scene.right ? 'side' : 'main' });
      ask = null;
    } else if (item) item.lines.push(line);
  }
  if (final) closePart();
  return out;
}

/* ---- board items ---- */

// a tree (Huffman, families): depth goes right, children stack in the order written, a parent sits between them
function treeLayout(nodes, edges) {
  const kids = new Map(nodes.map(n => [n.id, []])), has = new Set();
  for (const e of edges) { if (has.has(e.to)) return false; has.add(e.to); kids.get(e.from).push(e.to); }
  const roots = nodes.filter(n => !has.has(n.id));
  if (roots.length !== 1 || ![...kids.values()].some(k => k.length > 1)) return false;
  const byId = new Map(nodes.map(n => [n.id, n]));
  let leaves = 0, deepest = 0;
  const place = (id, depth) => {
    const n = byId.get(id), ys = kids.get(id).map(k => place(k, depth + 1));
    deepest = Math.max(deepest, depth);
    n.x = depth;
    return (n.y = ys.length ? (ys[0] + ys.at(-1)) / 2 : leaves++);
  };
  place(roots[0].id, 0);
  for (const n of nodes) { n.x = Math.round(8 + 84 * n.x / deepest); n.y = Math.round(8 + 84 * n.y / Math.max(1, leaves - 1)); }
  return true;
}

// layered left to right; a long chain wraps into rows that snake back, so the joining edge stays short
export function layout(nodes, edges) {
  if (treeLayout(nodes, edges)) return;
  const level = new Map(nodes.map(n => [n.id, 0]));
  for (let i = 0; i < nodes.length; i++)
    for (const e of edges) if (!e.back && level.get(e.to) <= level.get(e.from)) level.set(e.to, level.get(e.from) + 1);
  const columns = [...new Set([...level.values()])].sort((a, b) => a - b).map(l => nodes.filter(n => level.get(n.id) === l));
  const rows = Math.ceil(columns.length / 4);
  columns.forEach((col, c) => col.forEach((n, k) => {
    const row = Math.floor(c / 4), inRow = Math.min(4, columns.length - row * 4);
    const at = row % 2 ? 3 - (c % 4) : c % 4, of = rows > 1 ? 4 : inRow;
    n.x = of === 1 ? 50 : Math.round(12 + (76 * at) / (of - 1));
    const band = 84 / rows;
    n.y = Math.round(8 + band * row + (band * (k + 1)) / (col.length + 1));
  }));
}

// an operator at the start of $...$ needs something before it, or KaTeX sets it as a sign
const RELATION = /^\s*(=|<|>|\\(times|cdot|div|pm|leq?|geq?|approx|neq?|equiv|to|rightarrow|Rightarrow|implies)(?![A-Za-z]))/;
const spaced = (seg, first) => seg.replace(/\$([^$]*)\$/g, (m, tex) =>
  RELATION.test(tex) || (first ? /^\s*[+-]\s/ : /^\s*[+-]/).test(tex) ? `\${}${tex}$` : m);

// "a ~ b" -> segments; a ~ inside an open $ or { does not cut
function segments(line) {
  const out = [];
  let open = '';
  for (const x of line.replace(/^[-•]\s*/, '').split('~')) {
    open += open ? `~${x}` : x;
    const count = re => (open.replace(/\\[\\${}]/g, '').match(re) ?? []).length;
    if (count(/\$/g) % 2 || count(/\{/g) > count(/\}/g)) continue;
    out.push(open);
    open = '';
  }
  if (open) out.push(open);
  return out.map(x => x.trim()).filter(Boolean).map((x, i) => spaced(x, !i));
}

const numbered = rows => rows.map((r, i) => r.map((_, j) => `${i + 1}s${j + 1}`));

// one line of a drawing: "rect x y w h colour | label", on a canvas 100 wide and 60 high
const SHAPE_ARGS = { rect: 4, circle: 3, line: 4, arrow: 4, text: 2 };
function shape(line) {
  const [head, ...label] = line.replace(/^[-•]\s*/, '').split('|');
  const [kind, ...args] = head.trim().split(/\s+/);
  const n = args.slice(0, SHAPE_ARGS[kind]).map(Number);
  if (!Object.hasOwn(SHAPE_ARGS, kind) || n.length < SHAPE_ARGS[kind] || !n.every(Number.isFinite)) return [];
  const color = args[n.length]?.toLowerCase();
  return [{ kind, n: n.map(v => Math.max(0, Math.min(100, v))), ...(color && { color }), ...(label.length && { label: label.join('|').trim() }) }];
}

// -> {item (lesson JSON), pieces: [[part ids]] by 1-based cue number}
function build(spec) {
  const { type, id, rest, lines } = spec;
  const item = { id, type, slot: spec.slot };
  if (type === 'work') {
    item.lines = [rest, ...lines].map(segments).filter(l => l.length).slice(0, 8);
    return { item, pieces: numbered(item.lines) };
  }
  if (type === 'bar') {
    item.rows = [rest, ...lines].filter(Boolean).map(l => {
      const [label, ...segs] = l.replace(/^[-•]\s*/, '').split('|').map(x => x.trim());
      return { label, segs: segs.flatMap(x => {
        const m = x.match(/^(.*?)\s*(-?\d*\.?\d+)\s+(-?\d*\.?\d+)$/);
        return m && +m[2] < +m[3] ? [{ label: m[1], from: +m[2], to: +m[3] }] : [];
      }) };
    }).filter(r => r.segs.length).slice(0, 5);
    return { item, pieces: numbered(item.rows.map(r => r.segs)) };
  }
  // cells: 0-255 is a grey level, #rgb a colour, anything else is written as it is; "title" above each grid
  if (type === 'grid') {
    item.title = rest;
    const rows = lines.map(l => l.replace(/^(?:[-•]\s+|\|\s*)/, '').replace(/\|\s*$/, '').split(l.includes('|') ? '|' : /\s+/).map(x => x.trim()))
      .filter(r => r.some(Boolean)).slice(0, 10).map(r => r.slice(0, 14));
    const wide = Math.max(0, ...rows.map(r => r.length));
    item.rows = rows.map(r => [...r, ...Array(wide - r.length).fill('.')]);
    return { item, pieces: numbered(item.rows) };
  }
  if (type === 'draw') {
    item.alt = rest;
    // ids follow the written lines, so {d.3} still means line 3 when an earlier one was unreadable
    const made = lines.slice(0, 24).map((l, i) => shape(l).map(s => ({ id: `s${i + 1}`, ...s })));
    item.shapes = made.flat();
    return { item, pieces: made.map(m => m.map(s => s.id)) };
  }
  if (type === 'text') return { item: { ...item, text: rest || lines.join(' '), style: ['title', 'big', 'note'].includes(spec.style) ? spec.style : 'big' }, pieces: [] };
  if (type === 'callout') return { item: { ...item, text: rest || lines.join(' '), tone: ['key', 'warning', 'example', 'exam'].includes(spec.style) ? spec.style : 'key' }, pieces: [] };
  if (type === 'math') return { item: { ...item, tex: (rest || lines.join(' ')).replace(/^\$+|\$+$/g, '') }, pieces: [] };
  if (type === 'list') {
    item.entries = lines.map(l => l.replace(/^[-•]\s*/, '')).slice(0, 6);
    return { item, pieces: item.entries.map((_, i) => [String(i + 1)]) };
  }
  if (type === 'code') {
    item.language = rest || 'text';
    item.lines = lines.map(l => l.replace(/^>\s?/, '')).slice(0, 14);
    return { item, pieces: item.lines.map((_, i) => [String(i + 1)]) };
  }
  if (type === 'table') {
    item.columns = cells(rest).slice(0, 7);
    item.rows = lines.filter(l => l.includes('|') && !/^[|\s:-]+$/.test(l)).slice(0, 9)
      .map(l => { const c = cells(l); return item.columns.map((_, i) => c[i] ?? ''); });
    return { item, pieces: item.rows.map((_, r) => item.columns.map((__, c) => `r${r + 1}c${c + 1}`)) };
  }
  if (type === 'plot') {
    const [xLabel = '', yLabel = ''] = rest.split('|').map(x => x.trim());
    const series = lines.flatMap((l, i) => {
      const m = l.match(/^(line|points|area|bars)\s+([^:]*):\s*(.*)/);
      const points = m ? [...m[3].matchAll(/(-?[\d.]+)\s*,\s*(-?[\d.]+)/g)].map(p => [+p[1], +p[2]]) : [];
      return points.length ? [{ id: `s${i + 1}`, kind: m[1], label: m[2].trim(), points }] : [];
    });
    const range = k => {
      const v = series.flatMap(s => s.points.map(p => p[k]));
      return [Math.min(0, ...v), Math.max(1, ...v) * 1.1];
    };
    return { item: { ...item, xLabel, yLabel, xRange: range(0), yRange: range(1), series }, pieces: series.map(s => [s.id]) };
  }
  const nodes = [], edges = [], pieces = [];
  const node = label => {
    const key = label.trim().toLowerCase();
    let n = nodes.find(x => x.label.toLowerCase() === key);
    if (n) return [n, false];
    if (nodes.length === 18) return [null, false];
    nodes.push(n = { id: `n${nodes.length + 1}`, label: label.trim(), shape: label.trim().endsWith('?') ? 'diamond' : 'box' });
    return [n, true];
  };
  for (const l of [rest, ...lines].map(x => x.replace(/^[-•]\s+/, '')).filter(Boolean)) {
    const m = l.match(/^(.*?)\s*(?:->|→)\s*([^:]*)(?::\s*(.*))?$/);
    const piece = [];
    if (m) {
      const [a, newA] = node(m[1]), [b, newB] = node(m[2]);
      if (!a || !b) continue;
      // an edge back to an earlier node must not push the layout forward
      const e = { id: `e${edges.length + 1}`, from: a.id, to: b.id, arrow: true, back: !newB && !newA && nodes.indexOf(b) <= nodes.indexOf(a), ...(m[3] && { label: m[3].trim() }) };
      edges.push(e);
      piece.push(e.id, ...(newA ? [a.id] : []), ...(newB ? [b.id] : []));
    } else {
      const [n, isNew] = node(l);
      if (isNew) piece.push(n.id);
    }
    pieces.push(piece);
  }
  layout(nodes, edges);
  return { item: { ...item, nodes, edges: edges.map(({ back, ...e }) => e) }, pieces };
}

/* ---- scenes ---- */

/** "text {cue} text" -> {say, cues: [{at, mark, id, piece, cell}]} */
function cuesOf(text) {
  const cues = [];
  let say = '';
  const clean = x => x.replace(/ +([,.;:?!])/g, '$1').replace(/ {2,}/g, ' ').trim();
  speakable(text).split(/(\{[^{}]*\})/).forEach((x, i) => {
    if (!(i % 2)) { say += x; return; }
    const m = x.match(/^\{\s*(?:(?:show|fill|mark)\s+)?([*+!>-])?\s*([A-Za-z]\w*)(?:\.[rc]?(\d+))?(?:\.c?(\d+))?[^}]*\}$/);
    if (m) cues.push({ word: words(clean(say)).length, mark: TONE[m[1]], id: m[2], piece: m[3] && +m[3], cell: m[4] && +m[4] });
  });
  say = clean(say);
  return { say, cues: cues.map(c => ({ ...c, at: spokenAt(say, c.word) })) };
}

// a step is a sentence or two: the player rests after each, as a teacher does
function split(text) {
  const out = [''];
  // cut only where a space follows the stop, so the dot in {w.2} stays whole
  for (const s of text.split(/(?<=[.?!])(?=\s)/)) {
    if (out.at(-1) && words(out.at(-1).replace(/\{[^}]*\}/g, '')).length >= 12) out.push('');
    out[out.length - 1] += s;
  }
  return out.map(x => x.trim()).filter(Boolean);
}

function examAsk(q, exam) {
  const index = exam.letter ? exam.letter.charCodeAt(0) - 97 : q.correct;
  const choice = q.options?.length >= 2 && q.options.length <= 5 && index >= 0 && index < q.options.length;
  let why = exam.why || 'Check this one against your lecture.';
  if (q.uncertain && !/not (\w+ )?(sure|certain|official)|uncertain|debat|arguabl|judge?ment/i.test(why)) why += ' I am not fully sure of this one.';
  return {
    kind: choice ? 'choice' : 'reveal', question: q.text, options: choice ? q.options : [], ...(choice && { correct: index }),
    why: speakable(!choice && q.options?.length ? `${q.options.join('. ')}. ${why}` : why),
    exam: q.source === 'exam', from: q.source, examId: q.id, answerFromSource: !!q.answerFromSource,
    ...(q.file && { file: q.file, page: q.page }),
  };
}

// A piece the script never cued must not stand on the board before its neighbours: it would give the answer away.
// It appears where it is first pointed at, else with the next cued line, else with the last one.
function cueForgotten(built, steps) {
  for (const { item, pieces } of built) {
    const mine = steps.flatMap(s => s.cues.map(c => ({ s, c }))).filter(x => x.c.id === item.id && pieces[x.c.piece - 1]);
    const first = new Map(); // line -> where it is first written
    for (const x of mine) if (!x.c.mark && !first.has(x.c.piece)) first.set(x.c.piece, x);
    if (!first.size) continue; // nothing cued: the item appears whole
    const add = ({ s, c }, more) => s.cues.splice(s.cues.indexOf(c), 0, ...more.map(m => ({ word: c.word, at: c.at, id: item.id, ...m })));
    const lines = [...first.keys()].sort((a, b) => a - b);
    pieces.forEach((cells, i) => {
      const line = i + 1, own = mine.filter(x => x.c.piece === line);
      if (!first.has(line)) return add(own[0] ?? first.get(lines.find(n => n > line) ?? lines.at(-1)), [{ piece: line }]);
      const written = own.filter(x => !x.c.mark);
      if (!['work', 'bar', 'table', 'grid'].includes(item.type) || written.some(x => !x.c.cell)) return;
      const missing = cells.map((_, k) => k + 1).filter(k => !written.some(x => x.c.cell === k));
      add(first.get(line), missing.map(cell => ({ piece: line, cell })));
    });
  }
}

// Pictures are on the board, whole, from the start of their scene: revealed late, the board sat empty while the voice talked.
// In a "try it" scene only the first one is, so the others do not give the answer away.
export function showGraphics(scene) {
  const all = scene.items.filter(i => ['grid', 'draw'].includes(i.type)); // graphs still grow node by node
  const early = scene.steps.some(s => s.ask?.kind === 'try') ? all.slice(0, 1) : all;
  if (!early.length) return scene;
  const ids = new Set(early.map(i => i.id));
  for (const s of scene.steps) s.do = s.do.filter(a => !(a.op === 'show' && ids.has(a.target.split('/')[0])));
  scene.steps[0].do.push(...early.map(i => ({ op: 'show', target: i.id, at: 0 })));
  return scene;
}

/** One raw scene -> lesson scene. questions: {q1: {id, text, options, source, ...}}. null when nothing is left. */
export function compileScene(raw, id, questions = {}) {
  const same = x => String(x).toLowerCase().replace(/\W+/g, '');
  let built = raw.items.map(build).filter(b => (b.item.type === 'draw' ? b.item.shapes.length : !['work', 'bar', 'grid'].includes(b.item.type) || b.pieces.length)).slice(0, 10);
  // two items under one name would get the whole scene thrown away: rename the later ones (cues keep meaning the first)
  const names = new Set();
  for (const { item } of built) {
    while (names.has(item.id)) item.id += '_';
    names.add(item.id);
  }
  // the scene title is already written on top
  const rest = built.filter(b => b.item.type !== 'text' || same(b.item.text) !== same(raw.title));
  if (rest.length) built = rest;
  if (built.every(b => b.item.slot === 'side')) for (const b of built) b.item.slot = 'main';
  const byId = new Map(built.map(b => [b.item.id, b]));
  const steps = [];
  for (const step of raw.steps) {
    const q = step.exam && questions[step.exam.id];
    if (step.exam && !q) continue;
    if (step.exam && q.source !== 'exam' && /exam/i.test(step.say)) step.say = 'Here is a question from your lecture.';
    if (q?.source === 'exam' && !/exam/i.test(step.say)) step.say = `From your exam. ${step.say}`;
    const texts = split(step.say);
    texts.forEach((t, i) => steps.push({ ...cuesOf(t), ...(i === texts.length - 1 && { ask: step.ask, exam: step.exam, pause: step.pause }) }));
  }
  if (!steps.length) return null;
  // a TRY after the whole solution is pointless: ask it after the setup instead
  const end = steps.at(-1);
  if (end.ask?.kind === 'try' && steps.length > 3 && !steps[0].ask && !steps[0].exam) {
    steps[0].ask = end.ask;
    delete end.ask;
  }
  if (!built.length) {
    const b = { item: { id: 'title', type: 'text', style: 'title', slot: 'main', text: raw.title }, pieces: [] };
    built.push(b);
    byId.set('title', b);
  }
  cueForgotten(built, steps);
  // which pieces wait for their own cue; the rest come with their item
  const cued = new Set(steps.flatMap(s => s.cues).filter(c => !c.mark && c.piece).map(c => `${c.id}.${c.piece}`));
  // work and bar: pieces cued alone, and lines cued as a whole
  const alone = new Set(), whole = new Set();
  for (const c of steps.flatMap(s => s.cues)) if (!c.mark && c.piece) (c.cell ? alone : whole).add(c.cell ? `${c.id}/${c.piece}s${c.cell}` : `${c.id}/${c.piece}`);
  const shown = new Set();
  const show = (b, at, out) => {
    const { item, pieces } = b;
    if (shown.has(item.id)) return;
    shown.add(item.id);
    const blank = item.type === 'table' && pieces.some((_, i) => cued.has(`${item.id}.${i + 1}`));
    out.push({ op: 'show', target: item.id, ...(blank && { blank }), at });
    if (blank) pieces.forEach((p, i) => { if (!cued.has(`${item.id}.${i + 1}`)) out.push(...p.map(c => ({ op: 'fill', target: `${item.id}/${c}`, at }))); });
  };
  const lesson = steps.map((s, n) => {
    const out = [];
    for (const c of s.cues) {
      const b = byId.get(c.id);
      if (!b) continue;
      const piece = c.piece ? b.pieces[c.piece - 1] : null;
      show(b, c.at, out);
      if (['work', 'bar', 'grid'].includes(b.item.type)) {
        const line = `${c.id}/${c.piece}`;
        const one = piece && c.cell ? piece[c.cell - 1] : null;
        if (c.piece && (!piece || (c.cell && !one))) continue;
        const target = !piece ? c.id : one ? `${c.id}/${one}` : line;
        if (c.mark) out.push({ op: 'mark', target, tone: c.mark, at: c.at });
        else if (one) out.push(...[target, ...(whole.has(line) ? [line] : [])].map(t => ({ op: 'show', target: t, at: c.at })));
        else if (piece) {
          const rest = piece.map(p => `${c.id}/${p}`).filter(t => !alone.has(t));
          // the line is gated as soon as one of its pieces is; else it is shown as one thing
          out.push(...(rest.length < piece.length ? [...rest, line] : [line]).map(t => ({ op: 'show', target: t, at: c.at })));
        }
      } else if (c.mark) {
        const target = !piece ? b.item.id : b.item.type === 'table' ? `${b.item.id}/${c.cell ? `r${c.piece}c${c.cell}` : `r${c.piece}`}` : `${b.item.id}/${piece[0]}`;
        if (!piece || piece.length) out.push({ op: 'mark', target, tone: c.mark, at: c.at });
      } else if (piece && b.item.type === 'table') {
        (c.cell ? piece.slice(c.cell - 1, c.cell) : piece).forEach(cell => out.push({ op: 'fill', target: `${b.item.id}/${cell}`, at: c.at }));
      } else if (piece) piece.forEach(p => out.push({ op: 'show', target: `${b.item.id}/${p}`, at: c.at }));
    }
    const stepId = `${id}-${n + 1}`;
    let ask;
    if (s.exam) ask = examAsk(questions[s.exam.id], s.exam);
    else if (s.ask?.kind === 'try') ask = { ...s.ask, options: [], exam: false, answerFromSource: false };
    else if (s.ask) {
      const choice = s.ask.kind === 'choice' && s.ask.options.length >= 2 && s.ask.correct !== undefined;
      ask = {
        kind: choice ? 'choice' : 'reveal', question: s.ask.question || s.say, options: choice ? s.ask.options.slice(0, 5) : [],
        ...(choice && { correct: s.ask.correct }), why: speakable(s.ask.why) || 'Think it over, then carry on.', exam: false, answerFromSource: false,
      };
    }
    const say = ask && !ask.exam ? s.say.replace(/from your exam/gi, 'from your lecture') : s.say;
    return { id: stepId, say: say || 'Look at this.', do: out, ...(s.pause && { pause: true }), ...(ask && { ask }) };
  });
  // anything never cued still has to be seen
  const late = [];
  for (const b of built) show(b, 0, late);
  lesson[0].do.unshift(...late);
  const items = built.map(b => b.item);
  return showGraphics({ id, title: raw.title, layout: 'board', items, steps: lesson });
}

/** Code-built lesson of one part; a scene that cannot be repaired is dropped, never shown broken. */
export function compilePart(scenes, partId, questions = {}) {
  return scenes.flatMap((raw, i) => {
    const scene = compileScene(raw, `${partId}-s${i + 1}`, questions);
    if (!scene) return [];
    const lesson = { scenes: [scene] };
    tidy(lesson);
    const exams = Object.fromEntries(Object.values(questions).map(q => [q.id, { source: q.source }]));
    const asked = new Set(scene.steps.map(st => st.ask?.examId));
    // only this scene's questions are expected of it
    for (const id of Object.keys(exams)) if (!asked.has(id)) delete exams[id];
    const errors = validateLesson(lesson, { exams, lenient: true });
    return errors.length ? [] : [{ ...scene, pages: raw.pages, ...(raw.covers && { covers: raw.covers }), script: raw.src ?? [] }];
  });
}

// a written line as plain arithmetic; an unknown \command becomes ^ so its numbers are not judged
const plain = line => line.join(' ').replace(/\\[$,;! ]|\$/g, ' ').replace(/\\%/g, '%').replace(/\\times|\\cdot/g, '×').replace(/\\div/g, '÷')
  .replace(/\\[dt]?frac\s*\{\s*([\d.]+)\s*\}\s*\{\s*([\d.]+)\s*\}/g, '$1/$2').replace(/\\[A-Za-z]+/g, '^').replace(/\{,\}/g, ',').replace(/[{}]/g, '');

/** Board sums that can be parsed ("3 x 4 = 12") and are wrong. */
export function wrongSums(scenes) {
  const texts = scenes.flatMap(s => s.items).flatMap(i => [i.text, i.tex, ...(i.entries ?? []), ...(i.type === 'work' ? i.lines.map(plain) : []), ...(i.type === 'bar' ? [] : (i.rows ?? []).flat())]).filter(Boolean);
  const ops = { '+': (a, b) => a + b, '-': (a, b) => a - b, '−': (a, b) => a - b, x: (a, b) => a * b, '×': (a, b) => a * b, '*': (a, b) => a * b, '/': (a, b) => a / b, '÷': (a, b) => a / b };
  const n = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?)';
  const re = new RegExp(`(?<![\\d.,+\\-−x×*/÷^_]\\s*)${n}\\s*([+\\-−x×*/÷])\\s*${n}\\s*=\\s*${n}(?![\\d.,%])`, 'g');
  return texts.flatMap(t => [...String(t).matchAll(re)].filter(m => {
    const [a, b, c] = [m[1], m[3], m[4]].map(x => +x.replace(/,/g, ''));
    return Math.abs(ops[m[2]](a, b) - c) > Math.max(0.01 * Math.abs(c), 0.05);
  }).map(m => m[0]));
}
