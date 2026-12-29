// Pure board replay: no DOM. (scene, stepIndex, t) -> board state.
// t is the fraction of step stepIndex's narration already spoken; 1 = all its actions.

export function replay(scene, stepIndex, t = 1) {
  const s = { shown: {}, gated: {}, blank: {}, values: {}, marks: {}, points: [] };
  let pointAt = -1;
  // a part that is revealed on its own somewhere in the scene starts hidden
  for (const step of scene.steps) for (const a of step.do || []) {
    if (a.op === 'show' && a.target.includes('/')) s.gated[a.target] = true;
  }
  let seq = 0;
  for (let i = 0; i <= stepIndex && i < scene.steps.length; i++) {
    const acts = [...(scene.steps[i].do || [])].sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const a of acts) {
      if (i === stepIndex && (a.at || 0) > t) continue;
      const [id, part] = a.target.split('/');
      if (a.op === 'show') {
        s.shown[a.target] = true;
        if (part) s.shown[id] = true;
        if (a.blank) s.blank[id] = true;
      } else if (a.op === 'hide') {
        s.shown[a.target] = false;
      } else if (a.op === 'fill') {
        const m = /^r(\d+)c(\d+)$/.exec(part || '');
        const item = scene.items.find(x => x.id === id);
        if (!m || !item) continue;
        const [r, c] = [+m[1], +m[2]];
        s.values[a.target] = a.value ?? (r ? item.rows?.[r - 1]?.[c - 1] : item.columns?.[c - 1]) ?? '';
      } else if (a.op === 'mark' && a.tone === 'point') {
        // the teacher's fingers: everything named at the same moment, until the next thing is named or the step ends
        if (i !== stepIndex) continue;
        if ((a.at || 0) !== pointAt) { s.points = []; pointAt = a.at || 0; }
        s.points.push(a.target);
      } else if (a.op === 'mark') {
        s.marks[a.target] = { tone: a.tone || 'focus', seq: ++seq };
      } else if (a.op === 'unmark') {
        for (const k of Object.keys(s.marks)) {
          if (k === a.target || (!part && k.startsWith(id + '/'))) delete s.marks[k];
        }
      }
    }
  }
  return s;
}

export const itemVisible = (s, id) => s.shown[id] === true;

// keys: every part name that covers one element, e.g. ['r2c3','r2','c3']
export function partVisible(s, id, keys) {
  if (!itemVisible(s, id)) return false;
  const full = keys.map(k => id + '/' + k);
  if (full.some(k => s.shown[k] === false)) return false;
  return !full.some(k => s.gated[k]) || full.some(k => s.shown[k] === true);
}

export const pointedAt = (s, id, keys = [], needs = []) =>
  (keys.length ? [...keys, ...needs].some(k => s.points.includes(`${id}/${k}`)) : s.points.includes(id));

// latest mark wins
export function toneOf(s, id, keys = []) {
  let best = null;
  for (const k of keys.length ? keys.map(k => id + '/' + k) : [id]) {
    const m = s.marks[k];
    if (m && (!best || m.seq > best.seq)) best = m;
  }
  return best?.tone || '';
}

export function cellText(s, item, r, c) {
  const k = `${item.id}/r${r}c${c}`;
  if (k in s.values) return s.values[k];
  if (r === 0) return item.columns[c - 1];
  return s.blank[item.id] ? '' : item.rows[r - 1][c - 1];
}

// a session has two courses; parts without a version predate that and are Quick
export const versionOf = p => (p?.version === 'full' ? 'full' : 'quick');
export const partsIn = (session, v) => (session.parts || []).filter(p => versionOf(p) === v);
export const minutesOf = (session, v) => session.versions?.[v]?.minutes || partsIn(session, v).reduce((n, p) => n + (p.minutes || 0), 0);

// narration length when there is no audio
export function estimateSeconds(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2.5, words / 2.5 + 0.8);
}

// When a word is spoken, as a fraction of its narration: by letters, plus a pause after punctuation.
const weight = w => w.length + 2 + (/[.?!]["')]?$/.test(w) ? 6 : /[,;:]$/.test(w) ? 3 : 0);
export function spokenAt(text, wordIndex) {
  const all = String(text || '').trim().split(/\s+/).filter(Boolean).map(weight);
  const sum = list => list.reduce((a, b) => a + b, 0);
  return all.length ? sum(all.slice(0, wordIndex)) / sum(all) : 0;
}

// captions: at most `max` words at a time, cut at the end of a sentence, else at punctuation
export function captionChunks(text, max = 14) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (let from = 0; from < words.length;) {
    const next = words.slice(from, from + max);
    let n = next.findIndex(w => /[.?!]["')]?$/.test(w)) + 1;
    if (!n) n = from + next.length === words.length ? next.length : next.findLastIndex((w, i) => i >= 3 && /[,;:]$/.test(w)) + 1 || next.length;
    out.push({ from, words: next.slice(0, n) });
    from += n;
  }
  return out;
}
