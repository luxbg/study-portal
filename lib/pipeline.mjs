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
  await explain(s, dir, signal);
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

function content(dir, { lectures, exams, references = [], qs, ranges, notes, task }) {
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
    ...(notes ? [{ type: 'text', text: `<learner>\n${notes}\n</learner>` }] : []),
    { type: 'text', text: task },
  ];
}

// WebSearch only: the writer reads the student's files, so it gets nothing that can open an address they name
const call = (s, dir, signal, blocks, onText, tools, stage) => ask({
  stage, tools, system: fs.readFileSync(path.join(ROOT, 'prompts/lesson.md'), 'utf8'), content: blocks, cwd: dir, signal, onText,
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
async function stream(s, dir, signal, blocks, qs, onPart, { tools = 'WebSearch', stage = 'write' } = {}) {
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
      const next = onPart(raw, script);
      if (next) chain = chain.then(next).catch(e => { failed ??= e; });
    });
    return script;
  };
  let script;
  try {
    const result = await call(s, dir, signal, blocks, delta => {
      text += delta;
      if (/\n(PART|SCENE|TOPIC|SKIP|END)\b[^\n]*\n/.test(`\n${text.slice(-delta.length - 200)}`)) consume(false);
    }, tools, stage);
    text = result.text || text;
    s.cost = (s.cost ?? 0) + result.cost;
    script = consume(true);
    script.cost = result.cost;
    script.text = text;
  } finally {
    await chain;
  }
  if (failed) throw failed;
  if (!script.parts.length && stage === 'write') throw new Error('Claude returned no lesson. Press Start to try again.');
  return script;
}

const newPart = (s, fields) => ({ id: `p${s.nextPartId++}`, version: 'quick', goal: '', minutes: 3, examIds: [], status: 'planned', warnings: [], ...fields });

const asFiles = (s, dir, ids) => s.files.filter(f => ids.includes(f.id)).map(f => ({ id: f.id, name: f.name, pages: pagesOf(dir, f) }));

/** What to do with each finished PART of a call. */
const adder = (s, dir, signal, src, qs, seen) => (raw, script) => {
  seen?.(script);
  const part = newPart(s, { title: raw.title, goal: raw.goal, status: 'writing', src });
  const scenes = compilePart(raw.scenes, part.id, qs);
  if (!scenes.length) { s.nextPartId--; return null; }
  // what this part really shows: a scene the compiler had to drop does not count as taught
  part.covers = [...new Set(scenes.flatMap(x => x.covers ?? []))];
  part.pageRefs = scenes.flatMap(x => x.pages);
  for (const scene of scenes) delete scene.covers;
  writeDraft(s, dir, part, scenes);
  s.parts.push(part);
  countVersions(s);
  save(s);
  return () => finishPart(s, dir, part, signal);
};

async function quick(s, dir, signal) {
  // parts written before an interruption only need their voice
  for (const p of s.parts.filter(p => p.version === 'quick' && p.status !== 'ready')) await finishPart(s, dir, p, signal);
  await finish(s, dir, signal); // a lesson written before a pause still gets its checks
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
  const references = asFiles(s, dir, books.map(f => f.id));
  // kept on the session: a pause must not lose the checklist, or pay for the writing twice
  const todo = s.todo?.key === key ? s.todo : (s.todo = { key, items: [], nothing: [] });
  save(s);
  const made = s.parts.filter(p => p.version === 'quick' && p.src === key && (p.status === 'ready' || fs.existsSync(fileOf('draft.', dir, p.id))));
  const used = new Set(made.flatMap(p => p.examIds));
  const qs = aliases(questions.filter(q => !used.has(q.id)));
  todo.qs = qs;
  const add = adder(s, dir, signal, key, qs, script => {
    if (script.items.length > todo.items.length) todo.items = script.items;
    if (script.nothing.length > todo.nothing.length) todo.nothing = script.nothing;
  });

  const task = `MODE quick: search the web first, then write one complete video lesson of all the material. Take the time a good teacher takes in person for a student who sees this for the first time: never skimming, never dragging. There is no length target. One PART per topic; the first is a short opening. Every question in <questions> appears exactly once. Every worked example in the material is taught or named in a SKIP line. Language: ${s.language}. Do not deliberate long: the PLAN lines are your thinking, then write. After the last part write the SKIP lines, then END.` +
    (made.length ? `\nThese parts already exist, do not repeat them: ${made.map(p => p.title).join('; ')}. Write only the remaining ones.` : '') +
    (made.length && todo.items.length ? `\nYour ITEM list from before; keep these numbers and do not write the list again: ${todo.items.map(i => `${i.id} ${i.text}`).join('; ')}` : '') +
    (s.parts.some(p => p.version === 'quick' && p.src !== key) ? '\nThe course already covers earlier files: write only parts for this new material.' : '');
  step(s, 'write', 'Writing your lesson');
  const script = await stream(s, dir, signal, content(dir, { lectures, exams, references, qs, notes: s.notes, task }), qs, add);
  s.quickCost = (s.quickCost ?? 0) + script.cost;
  await repair(s, dir, signal, exams, qs, add);

  s.skipped.push(...script.skipped.map(x => ({ id: x.name, ...x })));
  s.planned.quick.push(...files.map(f => f.id));
  for (const f of [...files, ...books]) f.status = 'read';
  todo.written = true;
  countVersions(s);
  save(s);
  await finish(s, dir, signal);
}

/** Coverage, then proofreading, of the lesson just written. Safe to run again after a pause. */
async function finish(s, dir, signal) {
  const todo = s.todo;
  if (!todo?.written) return;
  const lectures = asFiles(s, dir, todo.key.split('+')).filter(f => !isExam(f.name) || s.files.find(x => x.id === f.id).kind !== 'exam');
  const references = asFiles(s, dir, s.files.filter(f => f.kind === 'reference').map(f => f.id));
  await cover(s, dir, signal, { todo, lectures, references }, adder(s, dir, signal, todo.key, {}));
  await proofread(s, dir, signal, { lectures, qs: todo.qs, parts: s.parts.filter(p => p.src === todo.key) });
  delete s.todo;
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
  const script = await stream(s, dir, signal, content(dir, { lectures: [], exams, ranges: [], qs: missing, task }), qs, add, { tools: '' });
  s.quickCost += script.cost;
}

/** Lecture items and pages that no playable scene teaches. */
export function gaps(lectures, { items, nothing }, parts) {
  const covered = new Set(parts.flatMap(p => p.covers ?? []));
  const seen = [...parts.flatMap(p => p.pageRefs ?? []), ...nothing];
  // shortcut: a page under 12 words counts as a title page; lower it if a real slide is ever that short
  const pages = lectures.flatMap(f => f.pages
    .filter(p => !p.duplicate && String(p.text ?? '').split(/\s+/).filter(Boolean).length >= 12)
    .filter(p => !seen.some(r => r.file === f.id && p.page >= r.from && p.page <= r.to))
    .map(p => ({ file: f.id, from: p.page, to: p.page })));
  return { items: items.filter(i => !covered.has(i.id)), pages };
}

/** One more call for whatever the lesson left out. What is still missing after it is said, not hidden. */
async function cover(s, dir, signal, { todo, lectures, references }, add) {
  if (todo.covered) return;
  const mine = () => s.parts.filter(p => p.src === todo.key);
  const note = async text => {
    const last = mine().at(-1);
    if (!last) return;
    last.warnings.push(text);
    const json = readJson(fileOf('', dir, last.id));
    if (json) writeJson(fileOf('', dir, last.id), { ...json, warnings: last.warnings });
  };
  const missing = gaps(lectures, todo, mine());
  if (missing.items.length || missing.pages.length) {
    step(s, 'write', 'Adding what was left out');
    const task = `MODE cover: the lesson left things out. Write only the PART or PARTs that teach them, as well taught as the rest, each scene with its pages and COVERS line. No ITEM list. Language: ${s.language}.` +
      `\nAlready taught: ${mine().map(p => p.title).join('; ') || '(nothing)'}.` +
      (missing.items.length ? `\nMissing items: ${missing.items.map(i => `${i.id} ${i.text}`).join('; ')}` : '') +
      (missing.pages.length ? `\nPages no scene used (write NOTHING for a page with nothing to teach): ${missing.pages.map(r => `${r.file.slice(1)}:${r.from}`).join(', ')}` : '');
    const extra = await stream(s, dir, signal, content(dir, { lectures, exams: [], references, qs: {}, notes: s.notes, task }), {}, add, { tools: '', stage: 'cover' });
    s.quickCost += extra.cost;
    const left = gaps(lectures, { items: todo.items, nothing: [...todo.nothing, ...extra.nothing] }, mine());
    const names = [...left.items.map(i => i.text), ...left.pages.map(r => `page ${r.from}`)];
    if (names.length) await note(`Maybe not covered, check your slides: ${names.join('; ')}`);
  }
  if (!todo.items.length) await note('No checklist of the slides was made, so only whole pages were checked.');
  todo.covered = true;
  save(s);
}

/** "I still don't get X": one more chapter on exactly that, from the same files. */
async function explain(s, dir, signal) {
  const of = kind => asFiles(s, dir, s.files.filter(f => f.status === 'read' && (f.kind ?? 'lecture') === kind).map(f => f.id));
  const check = () => proofread(s, dir, signal, { lectures: of('lecture'), qs: {}, parts: s.parts.filter(p => p.src === 'explain') });
  await check(); // one written before a pause
  while (s.explain?.length) {
    const request = s.explain[0];
    // answered once its first chapter exists, so a pause does not write it twice
    let taken = false;
    const answered = () => { if (!taken) { taken = true; s.explain.shift(); } };
    const task = `MODE explain: search the web first for another way to explain it. The student watched the lesson (chapters: ${s.parts.map(p => p.title).join('; ')}) and asks for more on what is in <request>. Write only one or two PARTs about exactly that. Do not repeat the earlier explanation: find where it probably lost them and come at it a different way, from the building blocks up, on a new small example, ending with a TRY. No ITEM list. Language: ${s.language}.\n<request>\n${request}\n</request>`;
    step(s, 'write', 'Writing your extra explanation');
    const script = await stream(s, dir, signal, content(dir, { lectures: of('lecture'), exams: [], references: of('reference'), qs: {}, notes: s.notes, task }), {}, adder(s, dir, signal, 'explain', {}, answered));
    s.quickCost = (s.quickCost ?? 0) + script.cost;
    answered();
    save(s);
    await check();
  }
}

const examsIn = scene => scene.steps.map(st => st.ask?.examId).filter(Boolean).sort().join();

/** A second reader redoes every example; a wrong board is replaced. The writer's own check misses its own slips. */
async function proofread(s, dir, signal, { lectures, qs, parts }) {
  const todo = parts.filter(p => p.status === 'ready' && !p.checked);
  if (!todo.length) return;
  step(s, 'write', 'Double-checking the examples');
  const load = p => readJson(fileOf('', dir, p.id));
  // scenes are told apart by their id: titles repeat, and in some languages compare as nothing
  const lesson = todo.flatMap(p => load(p)?.scenes ?? []).map(x => [`SCENE ${x.title}`, `FIXES ${x.id}`, ...(x.script ?? [])].join('\n')).join('\n\n');
  const task = `MODE check: you did not write the lesson in <lesson>; you proofread it. Trust nothing in it. Redo every calculation and trace every example yourself, one step at a time, starting from only what that example says it starts with (so the next free number, index or total follows from that start). Solve every TRY and ASK yourself. Check each fact against <material> and what you know. Reply with the single word OK if everything is right. Otherwise reply with the line "PART fix | fix" and then, for each wrong scene only, the whole corrected scene in the script format, keeping everything it teaches and its FIXES line unchanged. No other text. Language: ${s.language}.`;
  const blocks = [
    { type: 'text', text: `<material>\n${pagesText(lectures)}\n</material>\n<lesson>\n${lesson}\n</lesson>` },
    { type: 'text', text: task },
  ];
  try {
    const fixes = [];
    const reply = await stream(s, dir, signal, blocks, qs, raw => { fixes.push(...raw.scenes); return null; }, { tools: '', stage: 'check' });
    s.quickCost += reply.cost;
    for (const part of todo) {
      const json = load(part);
      let changed = false;
      for (const raw of fixes) {
        const i = json?.scenes.findIndex(x => x.id === raw.fixes) ?? -1;
        if (i < 0) continue;
        const old = json.scenes[i];
        const [scene] = compilePart([raw], part.id, qs);
        // a fix that loses a question, or cannot be played, is worse than the scene it replaces
        if (!scene || examsIn(scene) !== examsIn(old)) continue;
        delete scene.covers;
        delete scene.pages;
        Object.assign(scene, { id: old.id, source: old.source });
        scene.steps.forEach((st, n) => { st.id = `${old.id}-${n + 1}`; });
        await voice(s, dir, [scene], signal);
        json.scenes[i] = scene;
        changed = true;
      }
      if (changed) {
        // rev tells a player that is already open to fetch the chapter again
        part.rev = (part.rev ?? 0) + 1;
        part.warnings = [...part.warnings.filter(w => !w.startsWith('Check this arithmetic')), ...wrongSums(json.scenes).map(x => `Check this arithmetic: ${x}`)];
        writeJson(fileOf('', dir, part.id), { ...json, rev: part.rev, warnings: part.warnings });
      }
      part.checked = true;
      save(s);
    }
  } catch (e) {
    // the lesson is already made: a failed check must not undo it, but it is said
    if (signal.aborted) throw e;
    for (const part of todo) part.checked = true;
    todo.at(-1).warnings.push('The examples were not double-checked.');
    save(s);
  }
}
