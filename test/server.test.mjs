import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'study-test-'));
const PORT = 4600 + 1000 + Math.floor(Math.random() * 1000);
const env = { ...process.env, STUDY_DATA: data, STUDY_PORT: String(PORT), STUDY_CLAUDE_BIN: path.join(here, 'fake-claude.mjs'), STUDY_TTS_CMD: path.join(here, 'fake-tts.mjs') };
let server;

const mode = m => fs.writeFileSync(path.join(data, 'fake-mode'), m);
const calls = () => fs.existsSync(path.join(data, 'calls.log')) ? fs.readFileSync(path.join(data, 'calls.log'), 'utf8').trim().split('\n') : [];

function boot() {
  server = spawn(process.execPath, [path.join(here, '../server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', reject); });
}
const stop = signal => new Promise(resolve => { server.once('exit', resolve); server.kill(signal); });

// raw http so Host, Origin and dot segments reach the server untouched
function req(method, url, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: url, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    r.end(body);
  });
}
async function newSession(text = 'A queue is first in first out.') {
  const { json } = await req('POST', '/api/sessions', { body: JSON.stringify({ title: 'T' }) });
  assert.equal((await req('PUT', `/api/sessions/${json.id}/files?name=notes.txt`, { body: text })).status, 200);
  return json.id;
}
async function until(id, pred) {
  for (let i = 0; i < 200; i++) {
    const { json } = await req('GET', `/api/sessions/${id}`);
    if (pred(json)) return json;
    await new Promise(r => setTimeout(r, 50));
  }
  assert.fail(`timed out: ${(await req('GET', `/api/sessions/${id}`)).text}`);
}
const start = id => req('POST', `/api/sessions/${id}/start`);
const settled = s => s.status !== 'running';

test.before(() => {
  // a session saved before Quick and Full existed
  const dir = path.join(data, 'abcdefabcdefabcd');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ id: 'abcdefabcdefabcd', title: 'old', createdAt: '2026-01-01', status: 'ready', files: [], parts: [{ id: 'p1', minutes: 3, status: 'ready' }, { id: 'p2', minutes: 5, status: 'planned' }], planned: ['f1-1'], progress: {} }));
  // paused while it was still making a "full" part
  const half = path.join(data, 'fedcbafedcbafedc');
  fs.mkdirSync(half);
  fs.writeFileSync(path.join(half, 'session.json'), JSON.stringify({ id: 'fedcbafedcbafedc', title: 'half', createdAt: '2026-01-02', status: 'paused',
    files: [{ id: 'f1', name: 'a.txt', status: 'read', kind: 'lecture' }], parts: [{ id: 'p1', version: 'full', minutes: 4, status: 'planned', examIds: [] }],
    versions: {}, planned: { quick: ['f1'], full: ['f1'] }, skipped: [], want: { full: ['p1'] }, story: { protagonist: 'S', setting: 'b' } }));
  return boot();
});
test('old sessions become the full version', async () => {
  const { json } = await req('GET', '/api/sessions/abcdefabcdefabcd');
  assert.deepEqual(json.versions, { quick: { minutes: 0, skipped: [] }, full: { planned: true, minutes: 3 } }); // only ready parts count
  assert.equal(json.parts[0].version, 'full');
});
test.after(async () => { await stop('SIGTERM'); fs.rmSync(data, { recursive: true, force: true }); });

test('resuming an old session that wanted a full part drops it, without a call', async () => {
  mode('ok');
  const id = 'fedcbafedcbafedc';
  assert.equal((await start(id)).status, 200);
  const s = await until(id, settled);
  assert.deepEqual([s.status, s.want, s.parts[0].status, s.versions.full.minutes, calls()], ['ready', {}, 'planned', 0, []]);
});

test('one call makes the whole lesson; duplicate start is a no-op; media supports Range', async () => {
  mode('ok');
  const id = await newSession();
  await Promise.all([start(id), start(id), start(id)]);
  const s = await until(id, settled);
  assert.equal(s.status, 'ready', s.message);
  assert.deepEqual(calls(), ['quick', 'check']);
  assert.deepEqual(s.parts.map(p => [p.version, p.status]), [['quick', 'ready']]);
  assert.deepEqual([s.versions.quick.skipped.length, s.versions.quick.percent, s.versions.full.planned], [1, 1, false]);
  const part = (await req('GET', `/api/sessions/${id}/parts/p1`)).json;
  const ask = part.scenes[0].steps.find(x => x.ask?.why);
  const tried = part.scenes[0].steps.find(x => x.ask?.kind === 'try');
  assert.ok(tried.audio && !tried.whyAudio);
  assert.equal(part.scenes[0].source, 'notes, page 1');
  assert.ok(ask.whyAudio && ask.duration);

  const url = `/api/sessions/${id}/media/${part.scenes[0].steps[0].audio}`;
  const full = await req('GET', url);
  const some = await req('GET', url, { headers: { range: 'bytes=4-7' } });
  assert.equal(some.status, 206);
  assert.equal(some.text, full.text.slice(4, 8));
  assert.equal(some.headers['content-range'], `bytes 4-7/${full.text.length}`);
  assert.equal((await req('GET', url, { headers: { range: 'bytes=-3' } })).text, full.text.slice(-3));
  assert.equal((await req('GET', url, { headers: { range: 'bytes=999-' } })).status, 416);
  assert.equal((await req('DELETE', `/api/sessions/${id}/files/notes.txt`)).status, 409);

  const progress = { partId: 'p1', sceneId: 'p1-s1', stepId: 'p1-s1-2', sceneIndex: 0, stepIndex: 1, phase: 'why' };
  const saved = await req('PATCH', `/api/sessions/${id}/progress`, { body: JSON.stringify(progress) });
  assert.deepEqual(saved.json.progress, progress);

  const full2 = await req('POST', `/api/sessions/${id}/start`, { body: '{"version":"full"}' });
  assert.equal(full2.status, 400);
  assert.match(full2.json.error, /one lesson/);
  assert.equal((await req('POST', `/api/sessions/${id}/start`, { body: '{"version":"quick"}' })).status, 200);
  await until(id, settled);
  assert.deepEqual(calls(), ['quick', 'check']);
});

test('exam questions come from code; one left out costs one small repair call; later files only add', async () => {
  mode('forgetful');
  const id = await newSession();
  await start(id);
  await until(id, settled);
  const before = (await req('GET', `/api/sessions/${id}/parts/p1`)).text;
  const n = calls().length;
  await req('PUT', `/api/sessions/${id}/files?name=exam.txt`, { body: '1. Which leaves a queue first?\na) the oldest\nb) the newest\nAnswer: a' });
  await start(id);
  const s = await until(id, settled);
  assert.equal(s.status, 'ready', s.message);
  assert.deepEqual(calls().slice(n), ['quick', 'repair', 'check']);
  assert.equal((await req('GET', `/api/sessions/${id}/parts/p1`)).text, before);
  const added = s.parts.filter(p => p.version === 'quick').at(-1);
  assert.equal(added.exam, 1);
  const part = (await req('GET', `/api/sessions/${id}/parts/${added.id}`)).json;
  const { ask } = part.scenes[0].steps.find(x => x.ask?.exam);
  assert.deepEqual([ask.question, ask.options, ask.correct, ask.exam, ask.file], ['Which leaves a queue first?', ['the oldest', 'the newest'], 0, true, 'exam.txt']);
});

test('signed out pauses with needsLogin and one attempt', async () => {
  mode('auth');
  const before = calls().length;
  const id = await newSession();
  await start(id);
  const s = await until(id, settled);
  assert.equal(s.status, 'paused');
  assert.equal(s.reason, 'needsLogin');
  assert.equal(calls().length - before, 1);
});

test('usage limit mid-stream keeps the finished part; resume writes only the rest', async () => {
  mode('limit');
  const id = await newSession();
  await start(id);
  const s = await until(id, settled);
  assert.deepEqual([s.status, s.reason, s.parts.filter(p => p.status === 'ready').length], ['paused', 'limit', 1]);
  mode('ok');
  await start(id);
  const t = await until(id, settled);
  assert.equal(t.status, 'ready', t.message);
  assert.match(fs.readFileSync(path.join(data, 'task.log'), 'utf8').trim().split('\n').findLast(x => x.startsWith('MODE quick')), /already exist, do not repeat them: Queues/);
});

test('server killed mid-run: session comes back paused and resumes', async () => {
  mode('hang');
  const id = await newSession();
  await start(id);
  const n = calls().length;
  await until(id, () => calls().length > n);
  await stop('SIGTERM');
  await boot();
  assert.equal((await req('GET', `/api/sessions/${id}`)).json.status, 'paused');
  mode('ok');
  await start(id);
  assert.equal((await until(id, settled)).status, 'ready');
});

test('Claude Code that is not installed is reported as missing', async () => {
  const { authStatus } = await import('../lib/claude.mjs');
  process.env.STUDY_CLAUDE_BIN = '/nowhere/claude';
  assert.equal(await authStatus(), 'missing');
  delete process.env.STUDY_CLAUDE_BIN;
});

test('host, origin and path safety', async () => {
  const id = await newSession();
  assert.equal((await req('GET', '/api/sessions', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await req('GET', '/api/sessions', { headers: { host: `localhost:${PORT}` } })).status, 200);
  for (const origin of ['https://evil.example', 'null'])
    assert.equal((await req('POST', '/api/sessions', { headers: { origin }, body: '{"title":"x"}' })).status, 403);
  for (const url of ['/../server.mjs', '/%2e%2e%2fserver.mjs', '/..%2f..%2fetc%2fpasswd', `/api/sessions/${id}/media/pages/..%2fsession.json`,
    `/api/sessions/${id}/media/files/notes.txt`, `/api/sessions/${id}/parts/..%2fsession`, '/api/sessions/..%2f..'])
    assert.equal((await req('GET', url)).status, 404, url);
  for (const name of ['..%2fx.txt', '.hidden.txt', 'a%00.txt'])
    assert.equal((await req('PUT', `/api/sessions/${id}/files?name=${name}`, { body: 'x' })).status, 400, name);
  assert.equal((await req('PUT', `/api/sessions/${id}/files?name=x.exe`, { body: 'x' })).status, 415);
  assert.equal((await req('PATCH', `/api/sessions/${id}/progress`, { body: '{"partId":"nope"}' })).status, 400);
  assert.equal((await req('DELETE', `/api/sessions/${id}`)).status, 200);
  assert.ok(fs.readdirSync(path.join(data, '.trash')).some(n => n.startsWith(id))); // moved, not erased
});

test('a textbook is never taught alone, and also goes with lectures added later', async () => {
  mode('ok');
  const { json } = await req('POST', '/api/sessions', { body: JSON.stringify({ title: 'B' }) });
  const put = name => req('PUT', `/api/sessions/${json.id}/files?name=${encodeURIComponent(name)}`, { body: 'A queue is first in first out.' });
  await put('Book.txt');
  const before = calls().length;
  await start(json.id);
  assert.equal((await until(json.id, settled)).status, 'error');
  assert.equal(calls().length, before);
  await put('one.txt');
  await start(json.id);
  const first = await until(json.id, settled);
  await put('two.txt');
  await start(json.id);
  const second = await until(json.id, settled);
  assert.ok(second.parts.length > first.parts.length);
  const book = second.files.find(f => f.name === 'Book.txt');
  assert.deepEqual([book.kind, book.status], ['reference', 'read']);
});

test('what the lesson leaves out is asked for once; notes reach the writer; explain adds a chapter', async () => {
  mode('gappy');
  fs.rmSync(path.join(data, 'calls.log'), { force: true });
  const made = await req('POST', '/api/sessions', { body: JSON.stringify({ title: 'Gaps', notes: 'I am weak at order' }) });
  const id = made.json.id;
  await req('PUT', `/api/sessions/${id}/files?name=notes.txt`, { body: 'A queue is first in first out.' });
  await start(id);
  let s = await until(id, settled);
  assert.deepEqual([s.status, calls(), s.parts.length], ['ready', ['quick', 'cover', 'check'], 2]);
  assert.deepEqual(s.parts.flatMap(p => p.warnings), []);
  assert.match(fs.readFileSync(path.join(data, 'learner.log'), 'utf8'), /weak at order/);

  mode('ok');
  assert.equal((await req('POST', `/api/sessions/${id}/explain`, { body: JSON.stringify({ request: '  ' }) })).status, 400);
  assert.equal((await req('POST', `/api/sessions/${id}/explain`, { body: JSON.stringify({ request: 'order again' }) })).status, 200);
  s = await until(id, x => settled(x) && x.parts.length === 3);
  assert.deepEqual([s.status, s.explain, calls().slice(-2), s.parts.at(-1).status], ['ready', [], ['explain', 'check'], 'ready']);
});

test('the command line makes a lesson from a file and wishes', async () => {
  mode('ok');
  const file = path.join(data, 'cli.txt');
  fs.writeFileSync(file, 'A stack is last in first out.');
  const run = args => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(here, '../bin/study.mjs'), ...args], { env });
    let out = '';
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => out += d);
    child.on('close', code => resolve({ code, out }));
  });
  const bad = await run(['make', 'T', path.join(data, 'nope.pdf')]);
  assert.deepEqual([bad.code, /No such file/.test(bad.out)], [1, true]);
  const good = await run(['make', 'Stacks', file, '--notes', 'slowly']);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /Done\. 1 chapters: http:\/\/localhost:\d+\/#\/s\/[a-f0-9]{16}/);
});

test('the proofreader replaces a wrong board, and its spoken line is recorded', async () => {
  mode('sloppy');
  fs.rmSync(path.join(data, 'calls.log'), { force: true });
  const id = await newSession();
  await start(id);
  const s = await until(id, settled);
  assert.deepEqual([s.status, calls()], ['ready', ['quick', 'check']]);
  const { json } = await req('GET', `/api/sessions/${id}/parts/${s.parts[0].id}`);
  assert.equal(json.scenes.length, 1);
  assert.equal(json.scenes[0].steps[0].say, 'Now it is right.');
  assert.ok(json.scenes[0].steps[0].audio);
  // same ids as before, so saved progress still points at it
  assert.deepEqual([json.scenes[0].id, json.scenes[0].steps[0].id, json.rev, s.parts[0].rev, s.todo], ['p1-s1', 'p1-s1-1', 1, 1, undefined]);
});

test('a pause during the proofreading does not write the lesson twice', async () => {
  mode('slowcheck');
  fs.rmSync(path.join(data, 'calls.log'), { force: true });
  const id = await newSession();
  await start(id);
  await until(id, () => calls().includes('check'));
  await req('POST', `/api/sessions/${id}/pause`);
  mode('ok');
  await start(id);
  const s = await until(id, settled);
  assert.deepEqual([s.status, calls(), s.parts.length, s.parts[0].checked], ['ready', ['quick', 'check', 'check'], 1, true]);
});
