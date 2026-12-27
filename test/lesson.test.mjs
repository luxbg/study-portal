import test from 'node:test';
import assert from 'node:assert/strict';
import { validateLesson, tidy } from '../lib/lesson.mjs';

const good = () => ({ scenes: [{
  id: 's1', title: 'T', layout: 'split',
  items: [
    { id: 'tb', type: 'table', slot: 'main', columns: ['a', 'b'], rows: [['1', '2']] },
    { id: 'g', type: 'graph', slot: 'side', nodes: [{ id: 'n', label: 'N', x: 10, y: 10, shape: 'box' }], edges: [] },
  ],
  steps: [{ id: 's1-1', say: 'Look at the table.', do: [{ op: 'show', target: 'tb', blank: true }, { op: 'fill', target: 'tb/r1c2', at: 0.5 }, { op: 'show', target: 'g/n' }, { op: 'show', target: 'g' }],
    ask: { kind: 'choice', question: 'Q', options: ['x', 'y'], correct: 1, why: 'Because.', exam: true, examId: 'e1', answerFromSource: true } }],
}] });
const exams = { e1: { options: ['x', 'y'] } };

test('valid lesson passes', () => assert.deepEqual(validateLesson(good(), { exams }), []));

test('each broken rule is reported', () => {
  const cases = {
    'does not exist': l => l.scenes[0].steps[0].do[1].target = 'tb/r5c1',
    'is not an item': l => l.scenes[0].steps[0].do[0].target = 'zz',
    'read aloud': l => l.scenes[0].steps[0].say = 'so $x$ is',
    'non-empty': l => l.scenes[0].steps[0].say = '',
    'exactly 2 string cells': l => l.scenes[0].items[0].rows = [['1']],
    'with "blank": true': l => delete l.scenes[0].steps[0].do[0].blank,
    'duplicate item id': l => l.scenes[0].items[1].id = 'tb',
    '0-based index': l => l.scenes[0].steps[0].ask.correct = 2,
    'unknown examId': l => l.scenes[0].steps[0].ask.examId = 'e9',
    'exactly these options': l => l.scenes[0].steps[0].ask.options = ['y', 'x'],
    'never asked': l => delete l.scenes[0].steps[0].ask,
    'never shown': l => l.scenes[0].steps[0].do.splice(2),
    'layout "split"': l => l.scenes[0].layout = 'single',
  };
  for (const [message, breakIt] of Object.entries(cases)) {
    const l = good();
    breakIt(l);
    assert.match(validateLesson(l, { exams }).join('\n'), new RegExp(message), message);
  }
});

test('garbage does not throw', () => {
  for (const x of [null, {}, { scenes: [null] }, { scenes: [{ items: [null], steps: [null] }] }]) assert.ok(validateLesson(x).length);
});

test('image names follow the media route rule', () => {
  const lesson = src => ({ scenes: [{ id: 's', title: 'T', layout: 'single', items: [{ id: 'i', type: 'image', slot: 'main', src, alt: 'a' }], steps: [{ id: 't', say: 'Look.', do: [{ op: 'show', target: 'i' }] }] }] });
  assert.deepEqual(validateLesson(lesson('pages/f1-2.png')), []);
  for (const src of ['pages/a.b.png', 'pages/f1.json', 'pages/../x.png']) assert.equal(validateLesson(lesson(src)).length, 1, src);
});

test('a lecture question is never called an exam question', () => {
  const lesson = say => { const l = good(); l.scenes[0].steps[0].say = say; return l; };
  const from = source => ({ e1: { options: ['x', 'y'], source } });
  assert.match(validateLesson(lesson('This one is from your exam.'), { exams: from('lecture') }).join('\n'), /not from an exam/);
  assert.deepEqual(validateLesson(lesson('A question from your lecture.'), { exams: from('lecture') }), []);
  assert.deepEqual(validateLesson(lesson('This one is from your exam.'), { exams: from('exam') }), []);
});

test('tidy drops harmless faults but not wrong teaching', () => {
  const l = good();
  l.scenes[0].items.push({ id: 'x', type: 'text', slot: 'main', text: 'unused', style: 'note' });
  l.scenes[0].steps[0].do.push({ op: 'show', target: 'g_unused' }, { op: 'fill', target: 'g/n' });
  assert.equal(tidy(l).length, 3);
  assert.deepEqual(validateLesson(l, { exams, lenient: true }), []);
  l.scenes[0].steps[0].ask.options = ['y', 'x'];
  tidy(l);
  assert.match(validateLesson(l, { exams, lenient: true }).join('\n'), /exactly these options/);
});

test('board lessons: work, bar, box mark, try', () => {
  const lesson = () => ({ scenes: [{ id: 's', title: 'T', layout: 'board', items: [
    { id: 'w', type: 'work', slot: 'main', lines: [['a', 'b']] },
    { id: 'b', type: 'bar', slot: 'side', rows: [{ label: 'x', segs: [{ label: 'A', from: 0, to: 1 }] }] },
  ], steps: [{ id: 't', say: 'Look.', do: [{ op: 'show', target: 'w/1s2' }, { op: 'show', target: 'b/1s1' }, { op: 'mark', target: 'w/1', tone: 'box' }],
    ask: { kind: 'try', question: 'Q', options: [], why: '', exam: false, answerFromSource: false } }] }] });
  assert.deepEqual(validateLesson(lesson()), []);
  for (const breakIt of [l => l.scenes[0].steps[0].do[0].target = 'w/1s3', l => l.scenes[0].items[1].rows[0].segs[0].to = 0, l => l.scenes[0].steps[0].ask.kind = 'reveal']) {
    const l = lesson();
    breakIt(l);
    assert.ok(validateLesson(l).length);
  }
});
