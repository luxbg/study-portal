import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateLesson } from '../lib/lesson.mjs';
import { replay, itemVisible, partVisible, toneOf, cellText, estimateSeconds, partsIn, minutesOf, captionChunks, spokenAt } from '../public/replay.js';

const load = n => JSON.parse(readFileSync(new URL(`../samples/${n}.json`, import.meta.url), 'utf8'));
const scene = (lesson, id) => lesson.scenes.find(s => s.id === id);
const item = (sc, id) => sc.items.find(i => i.id === id);

test('show, gated parts, blank fill, tones, unmark, timing', () => {
  const sc = { items: [{ id: 't', type: 'table', columns: ['a', 'b'], rows: [['1', '2']] }, { id: 'l', type: 'list', entries: ['x', 'y'] }], steps: [
    { do: [{ op: 'show', target: 't', blank: true }, { op: 'show', target: 'l/1' }] },
    { do: [{ op: 'fill', target: 't/r1c2', at: 0.5 }, { op: 'mark', target: 't/r1', tone: 'focus' }, { op: 'mark', target: 't/c2', tone: 'good', at: 0.9 }] },
    { do: [{ op: 'unmark', target: 't' }, { op: 'fill', target: 't/r1c2', value: '9' }, { op: 'hide', target: 'l' }] },
  ] };
  const t = sc.items[0];
  assert.equal(itemVisible(replay(sc, 0, -1), 't'), false);
  const a = replay(sc, 0);
  assert.equal(cellText(a, t, 1, 2), '');
  assert.equal(cellText(a, t, 0, 1), 'a');
  assert.equal(partVisible(a, 'l', ['1']), true);
  assert.equal(partVisible(a, 'l', ['2']), true, 'never shown on its own, so it comes with the list');
  assert.equal(cellText(replay(sc, 1, 0.4), t, 1, 2), '');
  assert.equal(cellText(replay(sc, 1, 0.5), t, 1, 2), '2');
  assert.equal(toneOf(replay(sc, 1, 0.5), 't', ['r1c2', 'r1', 'c2']), 'focus');
  assert.equal(toneOf(replay(sc, 1), 't', ['r1c2', 'r1', 'c2']), 'good', 'latest mark wins');
  const c = replay(sc, 2);
  assert.equal(toneOf(c, 't', ['r1c2', 'r1', 'c2']), '');
  assert.equal(cellText(c, t, 1, 2), '9');
  assert.equal(itemVisible(c, 'l'), false);
});

for (const name of ['simplex', 'kitchen-sink']) {
  const lesson = load(name);
  test(`${name}: targets exist, ids unique, tables rectangular`, () => {
    const ids = new Set();
    for (const sc of lesson.scenes) {
      for (const x of [sc, ...sc.items, ...sc.steps]) { assert.ok(!ids.has(sc.id + '.' + x.id), x.id); ids.add(sc.id + '.' + x.id); }
      assert.ok(sc.items.length >= 1 && sc.items.length <= 4, sc.id);
      for (const i of sc.items) if (i.type === 'table') assert.ok(i.rows.every(r => r.length === i.columns.length), i.id);
      for (const st of sc.steps) {
        assert.ok(st.say);
        if (st.ask?.kind === 'choice') assert.ok(st.ask.correct >= 0 && st.ask.correct < st.ask.options.length);
        for (const a of st.do) {
          const [id, part] = a.target.split('/');
          const i = item(sc, id);
          assert.ok(i, `${sc.id}: ${a.target}`);
          if (!part) continue;
          const m = /^([rc])(\d+)(?:c(\d+))?$/.exec(part);
          const ok = i.type === 'table' ? m && (m[3] ? +m[2] <= i.rows.length && +m[3] <= i.columns.length : +m[2] <= (m[1] === 'r' ? i.rows.length : i.columns.length))
            : i.type === 'list' ? +part <= i.entries.length : i.type === 'code' ? +part <= i.lines.length
            : i.type === 'graph' ? [...i.nodes, ...i.edges].some(n => n.id === part)
            : i.type === 'plot' ? i.series.some(s => s.id === part) : i.type === 'image' && i.regions.some(r => r.id === part);
          assert.ok(ok, `${sc.id}: ${a.target}`);
        }
      }
    }
  });
  test(`${name}: passes the writer's validator`, () => {
    const exams = Object.fromEntries(lesson.scenes.flatMap(s => s.steps).filter(s => s.ask?.examId).map(s => [s.ask.examId, {}]));
    assert.deepEqual(validateLesson(lesson, { exams }), []);
  });
  test(`${name}: seeking gives the same board as playing`, () => {
    for (const sc of lesson.scenes) sc.steps.forEach((st, n) => {
      const seek = replay(sc, n);
      // playing: time only moves forward through the step
      let played;
      for (let t = 0; t <= 1.0001; t += 0.01) played = replay(sc, n, Math.min(1, t));
      assert.deepEqual(played, seek);
      if (n) assert.deepEqual(replay(sc, n, -1), replay(sc, n - 1), 'entering a step = state after the previous one');
      assert.deepEqual(replay(sc, n), seek, 'replay does not mutate the scene');
    });
  });
}

test('simplex arithmetic: recompute every tableau, ratio, corner and the exam answer', () => {
  const L = load('simplex');
  const nums = rows => rows.map(r => r.slice(1).map(Number));
  const pivot = m => {
    const obj = m.at(-1);
    const col = obj.indexOf(Math.min(...obj.slice(0, -1)));
    const ratios = m.slice(0, -1).map(r => (r[col] > 0 ? r.at(-1) / r[col] : Infinity));
    const row = ratios.indexOf(Math.min(...ratios));
    const p = m[row].map(v => v / m[row][col]);
    return { col, row, ratios, next: m.map((r, i) => (i === row ? p : r.map((v, j) => v - r[col] * p[j]))) };
  };
  // the model: 2x+y<=8, x+2y<=10, max 5x+2y
  const t0 = [[2, 1, 1, 0, 8], [1, 2, 0, 1, 10], [-5, -2, 0, 0, 0]];
  const step = pivot(t0);
  assert.deepEqual([step.col, step.row, step.ratios], [0, 0, [4, 10]]);
  assert.ok(step.next.at(-1).slice(0, -1).every(v => v >= 0), 'one iteration reaches the optimum');
  for (const [sid, tid] of [['build', 't0'], ['enter', 't'], ['ratio', 't'], ['pivot', 'old']]) assert.deepEqual(nums(item(scene(L, sid), tid).rows), t0, sid);
  for (const [sid, tid] of [['pivot', 'new'], ['read', 't']]) assert.deepEqual(nums(item(scene(L, sid), tid).rows), step.next, sid);
  // what is actually on the board at the end
  const p = scene(L, 'pivot'), end = replay(p, p.steps.length - 1);
  for (const [r, row] of step.next.entries()) for (const [c, v] of row.entries()) assert.equal(Number(cellText(end, item(p, 'new'), r + 1, c + 2)), v);
  // corners: all feasible, A is best, and profits shown are right
  const corners = [[0, 0], [4, 0], [2, 4], [0, 5]];
  assert.ok(corners.every(([x, y]) => 2 * x + y <= 8 && x + 2 * y <= 10));
  assert.deepEqual(item(scene(L, 'region'), 'corners').rows.map(r => +r[1]), corners.map(([x, y]) => 5 * x + 2 * y));
  assert.equal(Math.max(...corners.map(([x, y]) => 5 * x + 2 * y)), step.next.at(-1).at(-1));
  // exam: x+y<=4, x+3y<=6, max 3x+2y
  const exam = pivot([[1, 1, 1, 0, 4], [1, 3, 0, 1, 6], [-3, -2, 0, 0, 0]]);
  assert.deepEqual([exam.ratios, exam.row], [[4, 6], 0]);
  assert.ok(exam.next.at(-1).slice(0, -1).every(v => v >= 0));
  assert.deepEqual([exam.next[0].at(-1), exam.next.at(-1).at(-1)], [4, 12]);
});

test('timer estimate grows with words', () => {
  assert.equal(estimateSeconds(''), 2.5);
  assert.ok(estimateSeconds('one two three four five six seven eight nine ten') > 4);
});

test('versions: parts without one are Quick, minutes come from the server or the parts', () => {
  const s = { parts: [{ id: 'a', minutes: 3 }, { id: 'b', version: 'full', minutes: 17 }, { id: 'c', version: 'quick', minutes: 2 }] };
  assert.deepEqual(partsIn(s, 'quick').map(p => p.id), ['a', 'c']);
  assert.deepEqual(partsIn(s, 'full').map(p => p.id), ['b']);
  assert.equal(minutesOf(s, 'quick'), 5);
  assert.equal(minutesOf({ ...s, versions: { full: { minutes: 68 } } }, 'full'), 68);
});

test('captions: short chunks cut at punctuation, nothing lost', () => {
  const say = 'So we start here. Then we take the total distance, which is two hundred and forty kilometers, and divide it by the total time of five hours to get the answer';
  const chunks = captionChunks(say);
  assert.equal(chunks[0].words.join(' '), 'So we start here.');
  assert.ok(chunks.every(c => c.words.length <= 14 && c.words.length));
  assert.ok(/,$/.test(chunks[1].words.at(-1)));
  assert.equal(chunks.flatMap(c => c.words).join(' '), say);
  assert.equal(chunks[1].from, 4);
  assert.ok(spokenAt(say, chunks[1].from) > 0);
  assert.deepEqual(captionChunks(''), []);
});

test('work pieces stay hidden while their line or themselves are still to come', () => {
  const sc = { items: [{ id: 'w', type: 'work', lines: [['a', 'b'], ['c', 'd']] }], steps: [{ do: [
    { op: 'show', target: 'w' }, { op: 'show', target: 'w/2', at: 0.5 }, { op: 'show', target: 'w/2s2', at: 0.8 }] }] };
  const piece = (t, l, s) => { const st = replay(sc, 0, t); return partVisible(st, 'w', [`${l}s${s}`]) && partVisible(st, 'w', [String(l)]); };
  assert.equal(piece(0.1, 1, 2), true);
  assert.equal(piece(0.1, 2, 1), false);
  assert.equal(piece(0.6, 2, 1), true);
  assert.equal(piece(0.6, 2, 2), false);
  assert.equal(piece(1, 2, 2), true);
});

test('pointing lasts until the next step', () => {
  const scene = { items: [{ id: 'w', type: 'work', lines: [['a', 'b']] }], steps: [{ do: [{ op: 'show', target: 'w' }, { op: 'mark', target: 'w/1s2', tone: 'point', at: 0.5 }] }, { do: [] }] };
  assert.deepEqual([replay(scene, 0, 0.4).points, replay(scene, 0, 0.6).points, replay(scene, 1, 0).points], [[], ['w/1s2'], []]);
  scene.steps[0].do.push({ op: 'mark', target: 'w/1s1', tone: 'point', at: 0.5 }, { op: 'mark', target: 'w/1', tone: 'point', at: 0.9 });
  // named together light up together; the next name takes over
  assert.deepEqual([replay(scene, 0, 0.6).points, replay(scene, 0, 1).points], [['w/1s2', 'w/1s1'], ['w/1']]);
  assert.equal(replay(scene, 0, 1).marks['w/1s2'], undefined);
});
