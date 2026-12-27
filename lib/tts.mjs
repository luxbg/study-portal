import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { start } from './children.mjs';
import { ROOT, readJson, writeJson } from './store.mjs';
import { Pause } from './claude.mjs';

const VOICE = 'am_michael', SPEED = 0.92;
const PY = path.join(ROOT, 'tts/.venv/bin/python');
const fail = () => new Pause('voice', 'The voice engine is not working. Open Terminal in the study-portal folder, run: bash tts/setup.sh   then press Resume.');

export function voiceStatus() {
  if (process.env.STUDY_TTS_CMD) return 'ok';
  const need = [PY, 'tts/server.py', 'tts/models/kokoro-v1.0.onnx', 'tts/models/voices-v1.0.bin'];
  return need.every(f => fs.existsSync(path.resolve(ROOT, f))) ? 'ok' : 'missing';
}

// two workers: clips of one part are recorded side by side
const workers = [null, null], clips = new Map();
function boot() {
  if (voiceStatus() !== 'ok') throw fail();
  const [cmd, ...args] = process.env.STUDY_TTS_CMD ? [process.env.STUDY_TTS_CMD] : [PY, path.join(ROOT, 'tts/server.py')];
  const child = start(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  const w = { child, pending, next: 1, waiting: 0 };
  w.ready = new Promise((resolve, reject) => {
    const die = () => {
      const at = workers.indexOf(w);
      if (at >= 0) workers[at] = null;
      reject(fail());
      for (const p of pending.values()) p.reject(fail());
      pending.clear();
    };
    child.on('error', die);
    child.on('close', die);
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.ready) return resolve();
      pending.get(m.id)?.resolve(m);
      pending.delete(m.id);
    });
  });
  w.ready.catch(() => {});
  return w;
}

// The voice reads the letter A as "uh" and AB as a word. "eh" is how it says the letter; captions keep the original.
// shortcut: a sentence starting with A is the letter only before these words; extend the list when one is missed
const VERBS = 'covers|gets|gives|goes|is|has|was|then|and|or|to|plus|minus|times|equals|takes|keeps|starts|ends|comes|sits|lands|becomes|stays|owns|follows|followed|means|stands';
const LETTER_A = new RegExp(`(?<=[^.?!:\\s]\\s+)A\\b(?!['’])|\\bA(?=[,.;:]|\\s+(?:${VERBS})\\b)`, 'g');
const WORDS = /^(OR|IF|NO|OK|IN|ON|AT|BY|TO|GO|SO|WE|IT|IS|AS|AN|DO|UP|OF|BE)$/;
const letters = w => [...w].map(c => (c === 'A' ? 'eh' : c)).join(w.length > 4 ? ', ' : ' ');
export const pronounce = text => text
  .replace(/(?<![A-Z]{3} )\b[A-Z]{2,}\b/g, w => (/^(ROI|ERD|UML|BEP|MIS|[ABC]{3,})$/.test(w) || (w.length === 2 && !WORDS.test(w)) ? letters(w) : w))
  .replace(LETTER_A, 'eh');

/** Text -> {audio: "audio/<hash>.mp3", duration}. Existing and in-flight clips are reused. */
export function speak(dir, written) {
  const text = pronounce(written);
  const hash = createHash('sha256').update(`${VOICE}|${SPEED}|${text}`).digest('hex').slice(0, 24);
  const out = path.join(dir, `audio/${hash}.mp3`);
  if (!clips.has(out)) clips.set(out, record(dir, hash, text, out).finally(() => clips.delete(out)));
  return clips.get(out);
}

async function record(dir, hash, text, out) {
  const audio = `audio/${hash}.mp3`, meta = path.join(dir, `audio/${hash}.json`);
  const cached = readJson(meta);
  if (cached && fs.existsSync(out)) return { audio, duration: cached.duration };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const load = i => (workers[i] ? workers[i].waiting : -1);
  const slot = load(0) <= load(1) ? 0 : 1;
  const w = workers[slot] ??= boot();
  w.waiting++;
  await w.ready;
  const id = w.next++;
  const reply = await new Promise((resolve, reject) => {
    w.pending.set(id, { resolve, reject });
    w.child.stdin.write(JSON.stringify({ id, text, voice: VOICE, speed: SPEED, out }) + '\n');
  });
  w.waiting--;
  if (!reply.ok) throw new Error(`voice failed: ${reply.error}`);
  writeJson(meta, { duration: reply.duration });
  return { audio, duration: reply.duration };
}
