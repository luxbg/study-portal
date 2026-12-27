import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.resolve(process.env.STUDY_DATA || path.join(ROOT, 'data'));

export function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
export const writeJson = (file, value) => writeAtomic(file, JSON.stringify(value, null, 1));
export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return null; throw e; }
}

const sessions = new Map(), listeners = new Map();
export const dirOf = id => path.join(DATA, id);

export function loadAll() {
  fs.mkdirSync(DATA, { recursive: true });
  for (const id of fs.readdirSync(DATA)) {
    if (!/^[a-f0-9]{16}$/.test(id)) continue;
    const s = readJson(path.join(DATA, id, 'session.json'));
    if (!s) continue;
    sessions.set(id, s);
    if (!s.versions) migrate(s); else countVersions(s);
    save(s);
    if (s.status === 'running') {
      Object.assign(s, { status: 'paused', message: 'Interrupted. Press Resume to continue.' });
      for (const p of s.parts) if (p.status !== 'ready' && p.status !== 'error') p.status = 'planned';
      save(s);
    }
  }
}
const newVersions = () => ({ quick: { minutes: 0, skipped: [] }, full: { planned: false, minutes: 0 } });
// sessions from before Quick and Full: their plan is the full version
function migrate(s) {
  for (const p of s.parts) p.version = 'full';
  Object.assign(s, { versions: newVersions(), planned: { quick: [], full: s.planned ?? [] }, skipped: [], want: {} });
  countVersions(s);
}
export function countVersions(s) {
  // only questions from an exam file are "exam questions"; the rest were printed in lecture material
  const exam = new Set(s.files.filter(f => f.kind === 'exam').map(f => f.id));
  for (const p of s.parts) {
    const ids = p.examIds ?? [];
    p.exam = ids.filter(id => exam.has(id.split('-')[0])).length;
    p.questions = ids.length - p.exam;
  }
  // Pro plan: about 5.2% of a 5-hour limit per API dollar
  const percent = usd => {
    const p = usd * 5.2;
    return usd ? (p < 9.95 ? Math.max(0.1, Math.round(p * 10) / 10) : Math.round(p)) : undefined;
  };
  for (const p of s.parts) if (p.cost) p.percent = percent(p.cost);
  const minutes = v => s.parts.filter(p => p.version === v && (v === 'quick' || p.status === 'ready')).reduce((n, p) => n + p.minutes, 0);
  s.versions = {
    quick: { minutes: minutes('quick'), skipped: s.skipped.map(({ name, why }) => ({ name, why })), percent: percent(s.quickCost) },
    full: { planned: s.planned.full.length > 0, minutes: minutes('full') },
  };
}

export const get = id => sessions.get(id);
export const all = () => [...sessions.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export function create(title, language) {
  const s = {
    id: randomBytes(8).toString('hex'), title, language, createdAt: new Date().toISOString(),
    status: 'new', stage: '', message: '', files: [], parts: [], progress: {},
    versions: newVersions(), planned: { quick: [], full: [] }, skipped: [], want: {}, nextFileId: 1, nextPartId: 1,
  };
  sessions.set(s.id, s);
  save(s);
  return s;
}

export function save(s) {
  if (!sessions.has(s.id)) return;
  writeJson(path.join(dirOf(s.id), 'session.json'), s);
  for (const fn of listeners.get(s.id) ?? []) fn(s);
}
export function subscribe(id, fn) {
  if (!listeners.has(id)) listeners.set(id, new Set());
  listeners.get(id).add(fn);
  return () => listeners.get(id).delete(fn);
}

export function trash(s) {
  sessions.delete(s.id);
  const to = path.join(DATA, '.trash');
  fs.mkdirSync(to, { recursive: true });
  fs.renameSync(dirOf(s.id), path.join(to, `${s.id}-${Date.now()}`));
}
