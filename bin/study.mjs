#!/usr/bin/env node
// The one way in for other tools: hand over material and wishes, get a lesson back. Talks to the portal over HTTP.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.STUDY_PORT) || 4600;
const BASE = `http://localhost:${PORT}`;
const USAGE = `study make "Title" file... [--notes "weak spots, what to explain specially"] [--lang en]
study explain <session id> "what is still unclear"
study status <session id>
study list
study install-skill`;

const fail = msg => { console.error(msg); process.exit(1); };
const api = async (method, url, body) => {
  const res = await fetch(BASE + url, {
    method,
    body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    headers: body && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {},
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error ?? `request failed (${res.status})`);
  return json;
};
const health = () => api('GET', '/api/health').catch(() => null);
const pause = ms => new Promise(r => setTimeout(r, ms));

async function portal() {
  let h = await health();
  if (!h) {
    // left running: it is the app the student watches in
    const log = fs.openSync(path.join(ROOT, 'server.log'), 'a');
    spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { detached: true, stdio: ['ignore', log, log] }).unref();
    for (let i = 0; i < 50 && !h; i++) { await pause(200); h = await health(); }
    if (!h) fail(`The portal did not start. See ${path.join(ROOT, 'server.log')}`);
  }
  if (!(h.api >= 2)) fail(`An older portal is running on port ${PORT}. Close its window, then run this again.`);
  if (h.claude !== 'ok') fail('Claude Code is not signed in. Run: claude auth login');
  if (h.voice !== 'ok') fail(`The voice is not installed. Run: bash ${path.join(ROOT, 'tts/setup.sh')}`);
}

// prints each change; the watch link as soon as there is something to watch
async function follow(id, known = 0) {
  let said = '', linked = false;
  for (;;) {
    const s = await api('GET', `/api/sessions/${id}`);
    const first = s.parts.slice(known).find(p => p.status === 'ready');
    if (first && !linked) { linked = true; console.log(`Watch now (the rest is still being made): ${BASE}/#/s/${id}/watch/${first.id}`); }
    if (s.status !== 'running') {
      for (const f of s.files.filter(f => f.error)) console.log(`Could not read ${f.name}: ${f.error}`);
      for (const p of s.parts) for (const w of p.warnings ?? []) console.log(`Check (${p.title}): ${w}`);
      if (s.status !== 'ready') fail(`${s.message}\nSession ${id}. Open ${BASE}/#/s/${id} and press Resume.`);
      console.log(`Done. ${s.parts.length} chapters: ${BASE}/#/s/${id}${first ? `/watch/${first.id}` : ''}`);
      return;
    }
    if (s.message !== said) console.log(said = s.message);
    await pause(3000);
  }
}

const { values, positionals: [command, ...args] } = parseArgs({
  allowPositionals: true,
  options: { notes: { type: 'string', default: '' }, lang: { type: 'string', default: 'en' } },
});

if (command === 'make') {
  const [title, ...files] = args;
  if (!title || !files.length) fail(USAGE);
  // before a session exists, so a wrong path leaves nothing behind
  const missing = files.filter(f => !fs.statSync(f, { throwIfNoEntry: false })?.isFile());
  if (missing.length) fail(`No such file: ${missing.join(', ')}`);
  await portal();
  const { id } = await api('POST', '/api/sessions', { title, notes: values.notes, language: values.lang });
  console.log(`Session ${id}`);
  for (const f of files) await api('PUT', `/api/sessions/${id}/files?name=${encodeURIComponent(path.basename(f))}`, fs.readFileSync(f));
  await api('POST', `/api/sessions/${id}/start`);
  await follow(id);
} else if (command === 'explain') {
  const [id, request] = args;
  if (!id || !request) fail(USAGE);
  await portal();
  const s = await api('POST', `/api/sessions/${id}/explain`, { request });
  await follow(id, s.parts.length);
} else if (command === 'status') {
  await portal();
  const s = await api('GET', `/api/sessions/${args[0] ?? fail(USAGE)}`);
  console.log(`${s.title}: ${s.status}. ${s.message}\n${s.parts.map(p => `- ${p.title} (${p.status})`).join('\n')}\n${BASE}/#/s/${s.id}`);
} else if (command === 'list') {
  await portal();
  for (const s of await api('GET', '/api/sessions')) console.log(`${s.id}  ${s.status.padEnd(7)}  ${s.title}`);
} else if (command === 'install-skill') {
  const to = path.join(os.homedir(), '.claude/skills/study-portal/SKILL.md');
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, fs.readFileSync(path.join(ROOT, 'skill/study-portal/SKILL.md'), 'utf8').replaceAll('__PORTAL__', ROOT));
  console.log(`Installed ${to}. New Claude Code sessions will use the portal for lessons.`);
} else fail(USAGE);
