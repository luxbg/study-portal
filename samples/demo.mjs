// Adds a small voiced demo lesson (the example in prompts/lesson.md) without calling Claude. Restart the portal to see it.
import fs from 'node:fs';
import path from 'node:path';
import * as store from '../lib/store.mjs';
import { parseScript, compilePart } from '../lib/script.mjs';
import { speak } from '../lib/tts.mjs';
import { killAll } from '../lib/children.mjs';

const TITLE = 'Demo: binary search';
// not store.loadAll(): it would pause a build the running portal is doing
const have = fs.existsSync(store.DATA) && fs.readdirSync(store.DATA).some(id => store.readJson(path.join(store.DATA, id, 'session.json'))?.title === TITLE);
if (have) console.log('The demo is already installed.');
else {
  const prompt = fs.readFileSync(path.join(store.ROOT, 'prompts/lesson.md'), 'utf8');
  const [raw] = parseScript(prompt.slice(prompt.indexOf('PART Binary search'), prompt.indexOf('\nEND') + 4)).parts;
  const s = store.create(TITLE, 'en'), dir = store.dirOf(s.id);
  const scenes = compilePart(raw.scenes, 'p1').map(({ pages, ...scene }) => scene);
  let seconds = 0;
  for (const st of scenes.flatMap(x => x.steps)) {
    ({ audio: st.audio, duration: st.duration } = await speak(dir, st.say));
    seconds += st.duration;
  }
  store.writeJson(path.join(dir, 'parts/p1.json'), { id: 'p1', title: raw.title, warnings: [], scenes });
  s.parts.push({ id: 'p1', version: 'quick', title: raw.title, goal: raw.goal, minutes: Math.max(1, Math.round(seconds / 60)), examIds: [], status: 'ready', warnings: [] });
  Object.assign(s, { status: 'ready', message: 'Your course is ready.', nextPartId: 2 });
  store.countVersions(s);
  store.save(s);
  console.log(`Installed "${TITLE}". Restart the portal to see it.`);
}
killAll();
process.exit(0);
