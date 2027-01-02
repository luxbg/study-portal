import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseScript, compilePart, speakable, wrongSums } from '../lib/script.mjs';
import { validateLesson } from '../lib/lesson.mjs';
import { spokenAt, replay, partVisible } from '../public/replay.js';
import { parseQuestions } from '../lib/material.mjs';

const sample = fs.readFileSync(new URL('sample.txt', import.meta.url), 'utf8');
const q1 = { id: 'f2-q1', text: 'Which leaves first?', options: ['oldest', 'newest'], source: 'exam', uncertain: true, file: 'e.txt', page: 1 };

const valid = (scenes, exams = {}) => assert.deepEqual(validateLesson({ scenes }, { exams }), []);

test('sample script becomes a valid lesson', () => {
  const script = parseScript(`STORY Sara | a bakery\n${sample.replace('END', 'TOPIC Old | 1:1 | q1\nEND')}`);
  assert.deepEqual([script.parts.length, script.skipped.length], [1, 1]);
  const scenes = compilePart(script.parts[0].scenes, 'p1', { q1 });
  assert.equal(scenes.length, 1);
  valid(scenes, { 'f2-q1': q1 });
  const [scene] = scenes, [first, second, third, tried] = scene.steps;
  assert.equal(scene.layout, 'board');
  assert.deepEqual(scene.items.map(i => i.slot), ['main', 'main', 'main', 'main', 'side']);
  assert.doesNotMatch(first.say, /[{}]|e\.g\./);
  assert.ok(first.do[0].blank);
  assert.equal(first.do.find(a => a.target === 't/r2c2').at, spokenAt(first.say, first.say.split(' ').indexOf('then')));
  assert.ok(second.do.some(a => a.op === 'show' && a.target === 'g/n3') && second.do.some(a => a.op === 'mark' && a.target === 't/r1'));
  const asks = scene.steps.filter(x => x.ask).map(x => x.ask);
  assert.deepEqual(tried.ask, { kind: 'try', question: 'how long Lina waited', options: [], why: '', exam: false, answerFromSource: false });
  const [, mine, exam] = asks;
  assert.deepEqual([mine.correct, mine.exam, exam.question, exam.correct, exam.exam], [0, false, q1.text, 0, true]);
  assert.match(exam.why, /not fully sure/);
  assert.match(scene.steps.find(x => x.ask?.examId).say, /exam/);
});

test('work and bar pieces, box mark, KaTeX prefix, ~ inside math or braces', () => {
  const [scene] = compilePart(parseScript(sample).parts[0].scenes, 'p1', { q1 });
  const work = scene.items.find(i => i.id === 'w'), bar = scene.items.find(i => i.id === 'b');
  assert.deepEqual(work.lines, [['$n = 2$', '${}= 1 + 1$'], ['wait: $t ~ u$', '\\text{a ~ b}'], ['$x$', '${}- 3$', '${}\\times 4$']]);
  assert.deepEqual(bar.rows, [{ label: 'time', segs: [{ label: 'wait', from: 0, to: 2 }, { label: 'served', from: 2, to: 5 }] }]);
  const step = scene.steps[2], shows = step.do.filter(a => a.op === 'show').map(a => a.target);
  // line 1 has no piece cued alone; line 2 has piece 1 cued alone, so {w.2} brings only the rest
  assert.deepEqual(shows, ['w', 'w/1', 'w/2s1', 'w/2', 'w/2s2', 'w/2', 'b', 'b/1s1', 'b/1', 'b/1s2', 'b/1', 'w/3']);
  assert.deepEqual(step.do.filter(a => a.op === 'mark').map(a => [a.target, a.tone]), [['w/2s1', 'box'], ['b/1s2', 'focus']]);
  const at = Object.fromEntries(step.do.map(a => [a.target, a.at]));
  assert.equal(at['w/1'], 0);
  assert.equal(at['w/2s2'], spokenAt(step.say, step.say.split(' ').indexOf('All')));
});

test('long speech is cut without breaking cues', () => {
  const text = `PART a\nSCENE s\nwork w:\n- one ~ two\nSAY ${'word '.repeat(66)}end. {w.1.1} Then 3.5 more {w.1.2} words here.`;
  const [scene] = compilePart(parseScript(text).parts[0].scenes, 'p1');
  assert.equal(scene.steps.length, 2);
  assert.equal(scene.steps[1].say, 'Then 3.5 more words here.');
  assert.deepEqual(scene.steps[1].do.map(a => a.target), ['w', 'w/1s1', 'w/1s2']);
});

test('the example in the prompt parses and validates', () => {
  const prompt = fs.readFileSync(new URL('../prompts/lesson.md', import.meta.url), 'utf8');
  const script = parseScript(prompt.slice(prompt.indexOf('PLAN binary search'), prompt.indexOf('\nEND') + 4));
  const scenes = compilePart(script.parts[0].scenes, 'p1');
  assert.equal(scenes.length, 3);
  assert.ok(scenes[0].steps.some(s => s.pause) && scenes[0].steps.some(s => s.do.some(a => a.tone === 'point')));
  assert.equal(scenes[2].steps.filter(s => s.ask?.kind === 'try').length, 1);
  valid(scenes);
  assert.deepEqual(scenes[0].items.map(i => [i.type, i.slot]), [['text', 'main'], ['bar', 'main'], ['work', 'main']]);
  assert.deepEqual(wrongSums(scenes), []);
});

test('a half received script only marks finished scenes and parts', () => {
  const cut = sample.slice(0, sample.indexOf('SAY Her plates') + 8);
  const half = parseScript(cut, false);
  assert.deepEqual([half.parts[0].done, half.parts[0].scenes[0].done, half.parts[0].scenes[0].steps.length], [false, undefined, 4]);
  assert.equal(parseScript(`${cut}\nPART Next | x\n`, false).parts[0].done, true);
});

test('spoken text and board sums', () => {
  assert.equal(speakable('A -> B vs. C {t.1} $5'), 'A to B versus C {t.1} 5');
  assert.deepEqual(wrongSums([{ items: [{ text: '3 x 4 = 13' }, { text: '1 + 2 x 3 = 7' }, { rows: [['10 / 4 = 2.5']] },
    { type: 'work', lines: [['$\\frac{120}{60} = 3$'], ['$2 \\times 3$', '${}= 6$'], ['$x^2 - 3 = 1$', '$\\sqrt{4} + 1 = 3$']] }] }]), ['3 x 4 = 13', '120/60 = 3']);
});

test('exam questions are read in code', () => {
  const [a, b] = parseQuestions([{ page: 2, text: 'Notes\nQuestion (Final, 1): What is it?\na) one\nb) two\nStudent-made answer, not official: b. why\nQuestion (Case): Explain queues?\nAnswer: they wait' }]);
  assert.deepEqual([a.options, a.correct, a.answerFromSource, a.page, b.text], [['one', 'two'], 1, false, 2, 'Explain queues?']);
});

test('a TRY that comes after its own solution moves to the setup', () => {
  const script = parseScript('PART A | b\nSCENE S | 1:1\nwork w:\n- one\nSAY {w} Your turn.\nSAY First this.\nSAY Then that.\nSAY Done.\nTRY Solve it\nEND');
  const [scene] = compilePart(script.parts[0].scenes, 'p1');
  assert.deepEqual(scene.steps.map(s => s.ask?.kind), ['try', undefined, undefined, undefined]);
});

test('stage directions inside SAY are not spoken', () => {
  const script = parseScript('PART A | b\nSCENE S | 1:1\nwork w:\n- one\nSAY {w} TRY: solve this one now. PAUSE\nSAY We try again.\nEND');
  const [scene] = compilePart(script.parts[0].scenes, 'p1');
  assert.deepEqual(scene.steps.map(s => [s.say, s.pause]), [['Solve this one now.', true], ['We try again.', undefined]]);
});

test('a forgotten piece waits for its neighbours instead of spoiling the answer', () => {
  const script = parseScript('PART A | b\nSCENE S | 1:1\ntext h: s\nwork w:\n- one\n- two ~ three\n- four\n- five\nSAY {h} Start here with one {w.1} now.\nTRY Go on\nSAY Now comes {w.2.2} three.\nSAY And {w.4} five.\nEND');
  const [scene] = compilePart(script.parts[0].scenes, 'p1');
  assert.deepEqual(scene.items.map(i => i.id), ['w']);
  const on = i => { const s = replay(scene, i, 1); return ['1s1', '2s1', '2s2', '3s1', '4s1'].filter(k => partVisible(s, 'w', [k, k.split('s')[0]])); };
  assert.deepEqual([on(0), on(1), on(2)], [['1s1'], ['1s1', '2s1', '2s2'], ['1s1', '2s1', '2s2', '3s1', '4s1']]);
});

test('grid and draw become board graphics, and bad shapes are dropped', () => {
  const { parts } = parseScript(`PART P | g
SCENE S | 1:1
grid g: Image
40 200
#f00 .
draw d: a box
rect 10 10 30 20 blue | Lamp
arrow 0 0 999 10
script x
text 5 5 | last
SAY {g.1} Look. {g.2.1} Red. {d.1} A lamp.
END`);
  const [scene] = compilePart(parts[0].scenes, 'p1');
  const [g, d] = scene.items;
  assert.deepEqual(g.rows, [['40', '200'], ['#f00', '.']]);
  assert.deepEqual(d.shapes.map(s => [s.kind, s.n[2]]), [['rect', 30], ['arrow', 100], ['text', undefined]]);
  assert.equal(d.shapes[2].id, 's4'); // line 3 was dropped, the numbering holds
  // whole from the start: no row or cell waits for a cue
  assert.deepEqual(scene.steps[0].do.filter(a => a.op === 'show').map(a => a.target), ['g', 'd']);
});

test('grid keeps minus signs and squares off; an unreadable drawing does not take the scene', () => {
  const { parts } = parseScript(`PART P | g
SCENE S | 1:1
grid g: m
-1 0 1
- 2 3
draw d: junk
blob 1 2
SAY {g} Look.
END`);
  const [scene] = compilePart(parts[0].scenes, 'p1');
  assert.deepEqual(scene.items.map(i => i.type), ['grid']);
  assert.deepEqual(scene.items[0].rows, [['-1', '0', '1'], ['2', '3', '.']]);
});

test('two pictures under one name do not lose the scene', () => {
  const { parts } = parseScript(`PART P | g
SCENE S | 1:1
grid g: a
1 2
RIGHT
grid g: b
3 4
SAY {g} Look.
END`);
  const [scene] = compilePart(parts[0].scenes, 'p1');
  assert.deepEqual(scene.items.map(i => i.id), ['g', 'g_']);
  assert.deepEqual(scene.steps[0].do.filter(a => a.op === 'show').map(a => a.target), ['g', 'g_']);
});

test('a tree is laid out as a tree and list dashes are not node names', () => {
  const { parts } = parseScript(`PART P | g
SCENE S | 1:1
graph g:
- 8 -> A: 0
- 8 -> B: 1
- B -> C: 0
- B -> D: 1
SAY {g} Look.
END`);
  const [scene] = compilePart(parts[0].scenes, 'p1');
  const at = Object.fromEntries(scene.items[0].nodes.map(n => [n.label, n]));
  assert.deepEqual(Object.keys(at).sort(), ['8', 'A', 'B', 'C', 'D']);
  assert.ok(at.A.x === at.B.x && at.C.x > at.B.x && at.A.y < at.C.y && at.C.y < at.D.y);
});
