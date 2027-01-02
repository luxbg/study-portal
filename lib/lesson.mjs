// Pure lesson validation (no Node imports). Messages are fed back to the writer model.
const SHAPES = ['box', 'round', 'diamond', 'circle', 'actor', 'store'];
const HEADS = ['arrow', 'none', 'triangle', 'diamond', 'diamondFilled', 'crow'];
const STYLES = ['title', 'big', 'normal', 'note'];
const TONES = ['key', 'warning', 'example', 'exam'];
const MARKS = ['focus', 'box', 'good', 'bad', 'point'];
const KINDS = ['line', 'points', 'area', 'bars'];

const isStr = v => typeof v === 'string';
const full = v => isStr(v) && v.trim() !== '';
const arr = v => Array.isArray(v) ? v : [];
const words = s => String(s).trim().split(/\s+/).filter(Boolean).length;
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const pct = v => isNum(v) && v >= 0 && v <= 100;
const range = r => Array.isArray(r) && r.length === 2 && r.every(isNum) && r[0] < r[1];
// shared with the media route: what validates here must be servable
export const IMAGE_NAME = /^[\w-]+\.(png|jpg|gif|webp|svg)$/;
const UNSPEAKABLE = /[$\\`*#|<>{}_^]/;
// the voice reads these as the wrong word or spells out the dots
const MISREAD = /\b(IS|IT)\b|\be\.g\.|\bi\.e\.|\betc\b|\bvs\.?(?=\s)/;
// checks one item, returns the set of its targetable part names
function partsOf(item, err) {
  const ids = (list, what) => {
    const seen = new Set();
    for (const x of list) {
      if (!full(x?.id) || x.id.includes('/')) err(`every ${what} needs a non-empty id without "/"`);
      else if (seen.has(x.id)) err(`duplicate ${what} id "${x.id}"`);
      else seen.add(x.id);
    }
    return seen;
  };
  const cap = (text, what) => {
    if (!full(text)) err(`${what} must be non-empty text`);
    else if (words(text) > 25) err(`${what} has ${words(text)} words, max 25; shorten it and say the rest in "say"`);
  };
  const lines = (list, what, max) => {
    if (!Array.isArray(list) || !list.length || !list.every(isStr)) err(`${what} must be a non-empty array of strings`);
    else if (list.length > max) err(`${what} has ${list.length} entries, max ${max}; split into another item or scene`);
    return new Set(arr(list).map((_, i) => String(i + 1)));
  };
  switch (item.type) {
    case 'text':
      cap(item.text, 'text');
      if (!STYLES.includes(item.style)) err(`style must be one of ${STYLES.join(', ')}`);
      return new Set();
    case 'callout':
      cap(item.text, 'callout text');
      if (!TONES.includes(item.tone)) err(`tone must be one of ${TONES.join(', ')}`);
      return new Set();
    case 'math':
      if (!full(item.tex)) err('math needs "tex"');
      return new Set();
    case 'list':
      for (const e of arr(item.entries)) if (isStr(e) && words(e) > 25) err('a list entry is over 25 words');
      return lines(item.entries, 'list entries', 6);
    case 'code':
      return lines(item.lines, 'code lines', 14);
    case 'work': {
      const rows = arr(item.lines);
      if (!rows.length || rows.length > 8 || !rows.every(r => arr(r).length && r.every(full))) err('work needs 1-8 lines, each a list of text pieces');
      return new Set(rows.flatMap((r, i) => [String(i + 1), ...arr(r).map((_, j) => `${i + 1}s${j + 1}`)]));
    }
    case 'bar': {
      const rows = arr(item.rows);
      if (!rows.length || rows.length > 5) err('bar needs 1-5 rows');
      for (const r of rows)
        if (!isStr(r?.label) || !arr(r?.segs).length || !r.segs.every(g => isStr(g?.label) && isNum(g.from) && isNum(g.to) && g.from < g.to))
          err('each bar row needs a label and segs {label, from, to} with from < to');
      return new Set(rows.flatMap((r, i) => [String(i + 1), ...arr(r?.segs).map((_, j) => `${i + 1}s${j + 1}`)]));
    }
    case 'grid': {
      const rows = arr(item.rows);
      if (!rows.length || rows.length > 10 || !rows.every(r => arr(r).length && r.length <= 14 && r.every(isStr))) err('grid needs 1-10 rows of 1-12 text cells');
      return new Set(rows.flatMap((r, i) => [String(i + 1), ...arr(r).map((_, j) => `${i + 1}s${j + 1}`)]));
    }
    case 'draw': {
      const shapes = arr(item.shapes);
      if (!shapes.length || shapes.length > 24 || !shapes.every(s => arr(s?.n).every(isNum))) err('draw needs 1-24 shapes');
      return ids(shapes, 'shape');
    }
    case 'table': {
      const cols = arr(item.columns), rows = arr(item.rows);
      const out = new Set();
      if (!cols.length || cols.length > 9 || !cols.every(isStr)) err('table needs 1-9 string columns');
      if (!rows.length || rows.length > 9) err('table needs 1-9 rows');
      rows.forEach((r, i) => {
        if (!Array.isArray(r) || r.length !== cols.length || !r.every(isStr))
          err(`table row ${i + 1} must have exactly ${cols.length} string cells (same as columns)`);
      });
      for (let r = 0; r <= rows.length; r++) {
        out.add(`r${r}`);
        for (let c = 1; c <= cols.length; c++) out.add(`r${r}c${c}`);
      }
      cols.forEach((_, c) => out.add(`c${c + 1}`));
      return out;
    }
    case 'graph': {
      const nodes = arr(item.nodes), edges = arr(item.edges);
      if (!nodes.length || nodes.length > 18) err('graph needs 1-18 nodes');
      const nodeIds = ids(nodes, 'node');
      for (const n of nodes) {
        if (!pct(n?.x) || !pct(n?.y)) err(`node "${n?.id}" x and y must be numbers 0-100`);
        if (!SHAPES.includes(n?.shape)) err(`node "${n?.id}" shape must be one of ${SHAPES.join(', ')}`);
        if (!isStr(n?.label)) err(`node "${n?.id}" needs a label`);
      }
      for (const id of ids(edges, 'edge')) if (nodeIds.has(id)) err(`id "${id}" is used by both a node and an edge`);
      for (const e of edges) {
        if (!nodeIds.has(e?.from) || !nodeIds.has(e?.to)) err(`edge "${e?.id}" from/to must be node ids of the same graph`);
        if (e?.head !== undefined && !HEADS.includes(e.head)) err(`edge "${e.id}" head must be one of ${HEADS.join(', ')}`);
      }
      return new Set([...nodeIds, ...edges.map(e => e?.id)]);
    }
    case 'plot': {
      const series = arr(item.series);
      if (!range(item.xRange) || !range(item.yRange)) err('plot xRange and yRange must be [min, max] with min < max');
      if (!series.length) err('plot needs at least one series');
      for (const s of series) {
        if (!KINDS.includes(s?.kind)) err(`series "${s?.id}" kind must be one of ${KINDS.join(', ')}`);
        if (!arr(s?.points).length || !s.points.every(p => Array.isArray(p) && p.length === 2 && p.every(isNum)))
          err(`series "${s?.id}" points must be [x, y] number pairs`);
      }
      return ids(series, 'series');
    }
    case 'image':
      if (!isStr(item.src) || !item.src.startsWith('pages/') || !IMAGE_NAME.test(item.src.slice(6))) err('image src must be one of the given "pages/..." paths');
      if (!full(item.alt)) err('image needs alt text');
      for (const r of arr(item.regions))
        if (![r?.x, r?.y, r?.w, r?.h].every(pct)) err(`image region "${r?.id}" x,y,w,h must be percentages 0-100`);
      return ids(arr(item.regions), 'region');
    default:
      err(`unknown item type "${item.type}"`);
      return new Set();
  }
}

// on the last attempt these are accepted: ugly at worst, nothing wrong is taught
const COSMETIC = /words, max \d|over \d+ words|is over 25|has \d\d items|entries, max|table needs|is read aloud but/;

/**
 * Last attempt only: repair or drop what cannot break the lesson. Mutates it, returns what was done.
 */
export function tidy(lesson) {
  const done = [];
  arr(lesson?.scenes).forEach((scene, si) => {
    const note = m => done.push(`scene ${si + 1}: ${m}`);
    for (const item of arr(scene.items)) {
      if (scene.layout === 'single' && item.slot !== 'main') item.slot = 'main';
      if (item.type !== 'graph') continue;
      const nodes = new Set(arr(item.nodes).map(n => n?.id));
      item.edges = arr(item.edges).filter(e => (nodes.has(e?.from) && nodes.has(e?.to)) || (note(`dropped edge "${e?.id}" with a missing node`), false));
    }
    const parts = new Map(arr(scene.items).map(i => [i.id, { item: i, parts: partsOf(i, () => {}) }]));
    for (const step of arr(scene.steps)) {
      for (const k of ['say']) if (isStr(step[k])) step[k] = step[k].replace(/[*`#_]+/g, ' ').trim();
      if (isStr(step.ask?.why)) step.ask.why = step.ask.why.replace(/[*`#_]+/g, ' ').trim();
      step.do = arr(step.do).filter(a => {
        const [id, part, extra] = String(a?.target).split('/');
        const t = parts.get(id);
        const ok = t && extra === undefined && (part === undefined || t.parts.has(part)) &&
          ['show', 'hide', 'fill', 'mark', 'unmark'].includes(a.op) &&
          (a.op !== 'fill' || (t.item.type === 'table' && /^r[1-9]c\d$/.test(part ?? '')));
        if (!ok) { note(`dropped ${a?.op} on "${a?.target}"`); return false; }
        if (a.at !== undefined && !(isNum(a.at) && a.at >= 0 && a.at <= 1)) delete a.at;
        if (a.op === 'mark' && !MARKS.includes(a.tone)) a.tone = 'focus';
        if (t.item.type !== 'table') delete a.blank;
        return true;
      });
    }
    const actions = arr(scene.steps).flatMap(st => st.do);
    // filled cell by cell but shown full: show it blank
    for (const item of arr(scene.items)) {
      const show = actions.find(a => a.op === 'show' && a.target === item.id);
      if (item.type === 'table' && show && !show.blank && actions.some(a => a.op === 'fill' && a.value === undefined && a.target.startsWith(`${item.id}/`))) {
        show.blank = true;
        note(`showed table "${item.id}" blank`);
      }
    }
    // an item nothing shows is invisible anyway; a scene left with no items still fails validation
    const shown = new Set(actions.filter(a => a.op === 'show').map(a => a.target.split('/')[0]));
    const kept = arr(scene.items).filter(i => shown.has(i.id));
    if (kept.length && kept.length < scene.items.length) {
      for (const i of scene.items) if (!shown.has(i.id)) note(`dropped item "${i.id}" that is never shown`);
      scene.items = kept;
      for (const st of scene.steps) st.do = st.do.filter(a => shown.has(a.target.split('/')[0]));
    }
  });
  return done;
}

/**
 * @param exams  {id: {options?: string[], source?: 'exam'|'lecture'}} questions this lesson must ask
 * @param images Set of allowed image paths (optional)
 * @param lenient  accept cosmetic faults (generated lessons)
 * @returns string[] of problems, empty when valid
 */
export function validateLesson(lesson, { exams = {}, images, ...rules } = {}) {
  const errors = [];
  if (!lesson || !arr(lesson.scenes).length) return ['lesson needs a non-empty "scenes" array'];
  const sceneIds = new Set(), stepIds = new Set(), asked = new Set();
  lesson.scenes.forEach((scene, si) => {
    const err = m => errors.push(`scene ${si + 1}: ${m}`);
    if (!scene || typeof scene !== 'object') return err('scene must be an object');
    if (!full(scene.id) || sceneIds.has(scene.id)) err('scene id missing or duplicate');
    sceneIds.add(scene.id);
    if (!full(scene.title)) err('scene needs a title');
    if (!['board', 'single', 'split'].includes(scene.layout)) err('layout must be "board", "single" or "split"');
    const items = arr(scene.items);
    if (!items.length || items.length > 10) err(`has ${items.length} items, need 1-10; split the scene`);
    const targets = new Map(), shown = new Set();
    for (const item of items) {
      const ie = m => err(`item "${item?.id}": ${m}`);
      if (!full(item?.id) || item.id.includes('/')) { err('every item needs a non-empty id without "/"'); continue; }
      if (targets.has(item.id)) err(`duplicate item id "${item.id}"`);
      if (!['main', 'side'].includes(item.slot)) ie('slot must be "main" or "side"');
      if (scene.layout === 'single' && item.slot === 'side') ie('a "single" layout only has slot "main"; use layout "split"');
      if (item.type === 'image' && images && !images.has(item.src)) ie(`image "${item.src}" is not one of: ${[...images].join(', ') || '(none available)'}`);
      targets.set(item.id, { type: item.type, rows: item.rows, parts: partsOf(item, ie) });
    }
    if (!arr(scene.steps).length) err('needs at least one step');
    arr(scene.steps).forEach((step, ti) => {
      const se = m => err(`step ${ti + 1}: ${m}`);
      if (!full(step?.id) || stepIds.has(step.id)) se('step id missing or duplicate');
      stepIds.add(step?.id);
      const speech = (text, what, max) => {
        if (!full(text)) return se(`"${what}" must be non-empty`);
        const bad = text.match(UNSPEAKABLE);
        if (bad) se(`"${what}" is read aloud but contains "${bad[0]}"; write it as spoken words`);
        if (words(text) > max) se(`"${what}" is over ${max} words; split into more steps`);
      };
      speech(step?.say, 'say', 70);
      if (!Array.isArray(step?.do)) se('"do" must be an array (may be empty)');
      for (const a of arr(step?.do)) {
        const [id, part, extra] = String(a?.target).split('/');
        const t = targets.get(id);
        if (!t) { se(`target "${a?.target}" is not an item of this scene`); continue; }
        if (extra !== undefined || (part !== undefined && !t.parts.has(part))) {
          se(`target "${a.target}" does not exist; parts of "${id}" are: ${[...t.parts].join(', ') || '(none, target the item itself)'}`);
          continue;
        }
        if (a.at !== undefined && !(isNum(a.at) && a.at >= 0 && a.at <= 1)) se('"at" must be a number 0-1');
        if (a.op === 'show') {
          shown.add(id);
          if (a.blank !== undefined && t.type !== 'table') se('"blank" is only for showing a table');
        } else if (a.op === 'fill') {
          if (t.type !== 'table' || !/^r[1-9]c\d$/.test(part ?? '')) se(`"fill" needs a table body cell like "${id}/r1c2", got "${a.target}"`);
          if (a.value !== undefined && !isStr(a.value)) se('fill "value" must be a string');
        } else if (a.op === 'mark') {
          if (!MARKS.includes(a.tone)) se(`mark needs "tone": ${MARKS.join(', ')}`);
        } else if (a.op !== 'hide' && a.op !== 'unmark') se(`unknown op "${a.op}"`);
      }
      const ask = step?.ask;
      const spoken = `${step?.say ?? ''} ${ask?.why ?? ''}`;
      // false provenance: "exam" may only be claimed for a question that came from an exam file
      if (exams[ask?.examId]?.source === 'lecture' && /\bexams?\b/i.test(spoken))
        se('this is not from an exam: say "a question from your lecture" and do not mention an exam');
      if (ask === undefined) return;
      if (!full(ask.question)) se('ask needs a question');
      if (ask.kind !== 'try' || ask.why !== '') speech(ask.why, 'why', 150);
      if (typeof ask.exam !== 'boolean' || typeof ask.answerFromSource !== 'boolean') se('ask needs boolean "exam" and "answerFromSource"');
      const options = arr(ask.options);
      if (ask.kind === 'choice') {
        if (options.length < 2 || options.length > 5 || !options.every(full)) se('a "choice" ask needs 2-5 options');
        if (!Number.isInteger(ask.correct) || ask.correct < 0 || ask.correct >= options.length)
          se('"correct" must be the 0-based index of an option');
      } else if (ask.kind === 'reveal' || ask.kind === 'try') {
        if (options.length || ask.correct !== undefined) se(`a "${ask.kind}" ask has empty options and no "correct"`);
      } else se('ask kind must be "choice", "reveal" or "try"');
      if (ask.examId !== undefined) {
        const exam = Object.hasOwn(exams, ask.examId) ? exams[ask.examId] : null;
        if (!exam) return se(`unknown examId "${ask.examId}"; this part's exam ids: ${Object.keys(exams).join(', ') || '(none)'}`);
        asked.add(ask.examId);
        const want = arr(exam.options);
        if (want.length >= 2 && want.length <= 5 && (ask.kind !== 'choice' || want.join('\n') !== options.join('\n')))
          se(`exam question ${ask.examId} must be a "choice" ask with exactly these options in this order: ${JSON.stringify(want)}`);
      }
    });
    // a table shown full makes later fills invisible
    for (const [id, t] of targets) {
      if (t.type !== 'table') continue;
      const acts = arr(scene.steps).flatMap(st => arr(st?.do)).filter(a => isStr(a?.target) && a.target.split('/')[0] === id);
      const invisible = acts.some(a => {
        const cell = /\/r(\d)c(\d)$/.exec(a.target);
        return a.op === 'fill' && cell && (a.value === undefined || a.value === t.rows?.[cell[1] - 1]?.[cell[2] - 1]);
      });
      if (invisible && !acts.some(a => a.op === 'show' && a.blank)) err(`table "${id}" is filled cell by cell, so show it with "blank": true`);
    }
    for (const id of targets.keys()) if (!shown.has(id)) err(`item "${id}" is never shown; add a "show" action or remove it`);
  });
  for (const id of Object.keys(exams)) if (!asked.has(id)) errors.push(`exam question ${id} is never asked; add a step with ask.examId "${id}"`);
  return rules.lenient ? errors.filter(e => !COSMETIC.test(e)) : errors;
}
