import fs from 'node:fs';
import path from 'node:path';
import { ROOT, dirOf, readJson, writeJson, save, countVersions } from './store.mjs';
import { ask, Pause } from './claude.mjs';
import { start } from './children.mjs';
import { speak } from './tts.mjs';
import { parseScript, compilePart, wrongSums } from './script.mjs';
import { isExam, isReference, parseQuestions, pagesText, sheetsOf, questionsText } from './material.mjs';

// words of narration a minute
const WPM = 135;

const runs = new Map(); // sessionId -> {abort, done, again}
const resetBusy = s => { for (const p of s.parts) if (['writing', 'voicing'].includes(p.status)) p.status = 'planned'; };

/** s.want says a build is asked for and not finished; it survives pauses. */
function addWant(s) {
  // old sessions could ask for "full" parts, which are no longer made: resuming one of those alone builds nothing
  const onlyFull = s.want.full && !s.want.quick && !s.files.some(f => f.status === 'uploaded');
  delete s.want.full;
  if (!onlyFull) s.want.quick = true;
}

/** Start or resume. A start while running only adds to what will be built. */
export function startBuild(s) {
  addWant(s);
  const current = runs.get(s.id);
  if (current && !current.abort.signal.aborted) { current.again = true; save(s); return current.done; }
  const run = { abort: new AbortController(), again: false };
  runs.set(s.id, run);
  Object.assign(s, { status: 'running', message: 'Starting' });
  delete s.reason;
  save(s);
  run.done = (async () => {
    await current?.done; // a paused run may still be unwinding
    try {
      do { run.again = false; await build(s, run.abort.signal); }
      while (run.again && !run.abort.signal.aborted);
      if (run.abort.signal.aborted) return;
      Object.assign(s, { status: 'ready', stage: '', message: 'Your course is ready.', want: {} });
    } catch (e) {
      if (run.abort.signal.aborted && !(e instanceof Pause)) return;
      run.abort.abort();
      Object.assign(s, e instanceof Pause
        ? { status: 'paused', reason: e.reason, message: e.message }
        : { status: 'error', message: e.message });
      resetBusy(s);
    } finally {
      if (runs.get(s.id) === run) runs.delete(s.id);
      save(s);
    }
  })();
  return run.done;
}

export async function pauseBuild(s) {
  const run = runs.get(s.id);
  if (!run) return;
  run.abort.abort();
  resetBusy(s);
  Object.assign(s, { status: 'paused', message: 'Paused. Press Resume to continue.' });
  save(s);
  await run.done;
}
export const isRunning = s => runs.has(s.id);

function step(s, stage, message) {
  Object.assign(s, { stage, message });
  save(s);
}

async function build(s, signal) {
  const dir = dirOf(s.id);
  await ingest(s, dir, signal);
  if (s.want.quick) await quick(s, dir, signal);
}

/* ---- ingest ---- */

const python = () => {
  const venv = path.join(ROOT, 'ingest/.venv/bin/python');
  return fs.existsSync(venv) ? venv : 'python3';
};
const pagesFile = (dir, f) => path.join(dir, 'pages', `${f.id}.json`);
const pagesOf = (dir, f) => readJson(pagesFile(dir, f)) ?? [];

function runIngest(dir, f, signal) {
  return new Promise((resolve, reject) => {
    const child = start(python(), [path.join(ROOT, 'ingest/ingest.py'), dir, f.id, f.name], { stdio: ['ignore', 'ignore', 'pipe'] });
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(kill, 10 * 60_000);
    signal.addEventListener('abort', kill, { once: true });
    let err = '';
    child.stderr.on('data', d => err = (err + d).slice(-2000));
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
      code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || 'could not read this file'));
    });
  });
}

async function ingest(s, dir, signal) {
  for (const f of s.files.filter(f => f.status === 'uploaded' || f.status === 'error')) {
    if (signal.aborted) throw new Error('aborted');
    step(s, 'ingest', `Opening ${f.name}`);
    try {
      if (!fs.existsSync(pagesFile(dir, f))) await runIngest(dir, f, signal);
      f.pages = pagesOf(dir, f).length;
      f.status = 'ingested';
      delete f.error;
    } catch (e) {
      if (signal.aborted) throw e;
      Object.assign(f, { status: 'error', error: e.message });
    }
    save(s);
  }
  if (!s.files.some(f => f.status === 'ingested' || f.status === 'read'))
    throw new Error(s.files.length ? 'None of the files could be read.' : 'Add at least one file first.');
}

/* ---- material ---- */

/** Files split into lectures and exams (with their pages), and the questions of the exams. */
function material(s, dir, files) {
  const lectures = [], exams = [], questions = [];
  for (const f of files.filter(f => f.status === 'ingested' || f.status === 'read')) {
    const pages = pagesOf(dir, f);
    const found = (f.kind ?? (isExam(f.name) ? 'exam' : 'lecture')) === 'exam' ? parseQuestions(pages) : [];
    f.kind = found.length ? 'exam' : 'lecture'; // never claim "exam" without recognised questions
    if (!found.length) lectures.push({ id: f.id, name: f.name, pages });
    else {
      exams.push({ id: f.id, name: f.name, pages });
      found.forEach((q, i) => questions.push({ ...q, id: `${f.id}-q${i + 1}`, source: 'exam', file: f.name }));
    }
  }
  return { lectures, exams, questions };
}

const aliases = questions => Object.fromEntries(questions.map((q, i) => [`q${i + 1}`, q]));

function content(dir, { lectures, exams, references = [], qs, ranges, task }) {
  // with ranges: those lecture pages plus the exam pages its questions come from
  const seen = ranges && [...ranges, ...Object.values(qs).map(q => ({ file: q.id.split('-')[0], from: q.page, to: q.page }))];
  const sheets = sheetsOf([...lectures, ...exams], seen).flatMap(x => {
    const file = path.join(dir, x.path);
    return fs.existsSync(file) ? [{ type: 'text', text: x.label }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(file).toString('base64') } }] : [];
  });
  return [
    { type: 'text', text: `<material>\n<pages>\n${pagesText(lectures, ranges)}\n</pages>\n<questions>\n${questionsText(qs) || '(none)'}\n</questions>\n</material>` },
    ...(references.length ? [{ type: 'text', text: `<reference>\n${pagesText(references)}\n</reference>` }] : []),
    ...sheets,
    { type: 'text', text: task },
  ];
}

const call = (s, dir, signal, blocks, onText) => ask({
  stage: 'write', system: fs.readFileSync(path.join(ROOT, 'prompts/lesson.md'), 'utf8'), content: blocks, cwd: dir, signal, onText,
});

/* ---- parts ---- */

const fileOf = (s, dir, id) => path.join(dir, 'parts', `${id}.${s}json`);
const spoken = scenes => scenes.flatMap(x => x.steps).flatMap(st => [st.say, st.ask?.why]).filter(Boolean);
const wordsIn = scenes => spoken(scenes).join(' ').split(/\s+/).filter(Boolean).length;

async function voice(s, dir, scenes, signal) {
  if (s.language !== 'en') return; // the voice engine has no Arabic; other languages play silently
  for (const st of scenes.flatMap(x => x.steps)) {
    if (signal.aborted) throw new Error('aborted');
    ({ audio: st.audio, duration: st.duration } = await speak(dir, st.say));
    if (st.ask?.why) ({ audio: st.whyAudio, duration: st.whyDuration } = await speak(dir, st.ask.why));
  }
}

const sourceLine = (s, pages = []) => pages.map(r => {
  const f = s.files.find(f => f.id === r.file);
  return f && `${f.name.replace(/\.\w+$/, '')}, page${r.to > r.from ? `s ${r.from}-${r.to}` : ` ${r.from}`}`;
}).filter(Boolean).join('; ');

/** Voice a written part and make it playable. The draft survives a pause, so nothing is written twice. */
async function finishPart(s, dir, part, signal) {
  const draft = readJson(fileOf('draft.', dir, part.id));
  if (!draft) return;
  part.status = 'voicing';
  delete part.error;
  step(s, 'parts', `Recording voice: ${part.title}`);
  await voice(s, dir, draft.scenes, signal);
  if (signal.aborted) throw new Error('aborted');
  writeJson(fileOf('', dir, part.id), draft);
  fs.rmSync(fileOf('draft.', dir, part.id), { force: true });
  const seconds = draft.scenes.flatMap(x => x.steps).reduce((n, st) => n + (st.duration ?? 0) + (st.whyDuration ?? 0), 0);
  if (seconds) part.minutes = Math.max(1, Math.round(seconds / 60));
  part.status = 'ready';
  countVersions(s);
  save(s);
}

function writeDraft(s, dir, part, scenes) {
  for (const scene of scenes) { scene.source = sourceLine(s, scene.pages); delete scene.pages; }
  part.warnings = wrongSums(scenes).map(x => `Check this arithmetic: ${x}`);
  part.minutes = Math.max(1, Math.round(wordsIn(scenes) / WPM));
  part.examIds = scenes.flatMap(x => x.steps).map(st => st.ask?.examId).filter(Boolean);
  writeJson(fileOf('draft.', dir, part.id), { id: part.id, title: part.title, warnings: part.warnings, scenes });
}

/**
 * One streamed call. onScene voices early; onPart gets every finished part, in order.
 * Voicing runs beside the stream and never holds it up.
 */
async function stream(s, dir, signal, blocks, qs, onPart) {
  let text = '', made = 0, early = 0, chain = Promise.resolve(), failed;
  const queued = new Set();
  const consume = final => {
    const script = parseScript(text, final);
    script.parts.forEach((raw, i) => {
      raw.scenes.forEach((scene, j) => {
        if (!(scene.done || raw.done) || queued.has(`${i}.${j}`) || s.language !== 'en') return;
        queued.add(`${i}.${j}`);
        const lines = spoken(compilePart([scene], 'x', qs));
        early++;
        // speak() remembers each clip, so finishing the part later costs nothing extra
        for (const line of lines) speak(dir, line).catch(() => {});
      });
      if (!raw.done || i < made) return;
      made = i + 1;
      const next = onPart(raw);
      if (next) chain = chain.then(next).catch(e => { failed ??= e; });
    });
    return script;
  };
  let script;
  try {
    const result = await call(s, dir, signal, blocks, delta => {
      text += delta;
      if (/\n(PART|SCENE|TOPIC|SKIP|END)\b[^\n]*\n/.test(`\n${text.slice(-delta.length - 200)}`)) consume(false);
    });
    text = result.text || text;
    s.cost = (s.cost ?? 0) + result.cost;
    script = consume(true);
    script.cost = result.cost;
  } finally {
    await chain;
  }
  if (failed) throw failed;
  if (!script.parts.length) throw new Error('Claude returned no lesson. Press Start to try again.');
  return script;
}

const newPart = (s, fields) => ({ id: `p${s.nextPartId++}`, version: 'quick', goal: '', minutes: 3, examIds: [], status: 'planned', warnings: [], ...fields });

async function quick(s, dir, signal) {
  // parts written before an interruption only need their voice
  for (const p of s.parts.filter(p => p.version === 'quick' && p.status !== 'ready')) await finishPart(s, dir, p, signal);
  const covered = new Set(s.planned.quick.map(k => k.split('-')[0]));
  const readable = s.files.filter(f => f.status === 'ingested' || f.status === 'read');
  // textbooks are never a lesson of their own, and go with every later batch of lectures too
  const books = readable.filter(f => isReference(f.name));
  for (const f of books) f.kind = 'reference';
  const files = readable.filter(f => !isReference(f.name) && !covered.has(f.id));
  if (!files.length) {
    if (books.length && !s.parts.length) throw new Error('Add a lecture file too: a textbook alone is not taught.');
    for (const f of books) f.status = 'read'; // nothing left to build for them
    return;
  }
  const key = files.map(f => f.id).join('+');
  const { lectures, exams, questions } = material(s, dir, files);
  const references = books.map(f => ({ id: f.id, name: f.name, pages: pagesOf(dir, f) }));
  save(s);
  const made = s.parts.filter(p => p.version === 'quick' && p.src === key && (p.status === 'ready' || fs.existsSync(fileOf('draft.', dir, p.id))));
  const used = new Set(made.flatMap(p => p.examIds));
  const qs = aliases(questions.filter(q => !used.has(q.id)));
  const add = (raw) => {
    const part = newPart(s, { title: raw.title, goal: raw.goal, status: 'writing', src: key });
    const scenes = compilePart(raw.scenes, part.id, qs);
    if (!scenes.length) { s.nextPartId--; return null; }
    writeDraft(s, dir, part, scenes);
    s.parts.push(part);
    countVersions(s);
    save(s);
    return () => finishPart(s, dir, part, signal);
  };

  const task = `MODE quick: one complete video lesson of all the material. Take the time a good teacher takes in person for a student who sees this for the first time: never skimming, never dragging. There is no length target. One PART per topic; the first is a short opening. Every question in <questions> appears exactly once. Every worked example in the material is taught or named in a SKIP line. Language: ${s.language}. Do not deliberate long: the PLAN lines are your thinking, then write. After the last part write the SKIP lines, then END.` +
    (made.length ? `\nThese parts already exist, do not repeat them: ${made.map(p => p.title).join('; ')}. Write only the remaining ones.` : '') +
    (s.parts.some(p => p.version === 'quick' && p.src !== key) ? '\nThe course already covers earlier files: write only parts for this new material.' : '');
  step(s, 'write', 'Writing your lesson');
  const script = await stream(s, dir, signal, content(dir, { lectures, exams, references, qs, task }), qs, add);
  s.quickCost = (s.quickCost ?? 0) + script.cost;
  await repair(s, dir, signal, exams, qs, add);

  s.skipped.push(...script.skipped.map(x => ({ id: x.name, ...x })));
  s.planned.quick.push(...files.map(f => f.id));
  for (const f of [...files, ...books]) f.status = 'read';
  countVersions(s);
  save(s);
}

/** The one essential thing code cannot make up: exam questions the script left out. */
async function repair(s, dir, signal, exams, qs, add) {
  const have = new Set(s.parts.flatMap(p => (p.version === 'quick' ? p.examIds : [])));
  const missing = Object.fromEntries(Object.entries(qs).filter(([, q]) => !have.has(q.id)));
  if (!Object.keys(missing).length) return;
  step(s, 'write', `Adding ${Object.keys(missing).length} missed question(s)`);
  const task = `MODE repair: write ONE part titled "Exam practice" with one SCENE that has a small table or callout, then for every question in <questions> an EXAM and WHY line. Nothing else. Language: ${s.language}.`;
  const script = await stream(s, dir, signal, content(dir, { lectures: [], exams, ranges: [], qs: missing, task }), qs, add);
  s.quickCost += script.cost;
}
