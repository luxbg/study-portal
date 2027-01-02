// Router, home page and session page.
import { h, rich, icon, swap } from './dom.js';
import { api, sid, watch } from './api.js';
import { mountPlayer } from './player.js';
import { versionOf, partsIn, minutesOf } from './replay.js';

const root = document.getElementById('app');
let cleanup = () => {};

window.toggleTheme = () => {
  const dark = (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  localStorage.setItem('theme', document.documentElement.dataset.theme);
};
if (localStorage.getItem('theme')) document.documentElement.dataset.theme = localStorage.getItem('theme');

const sessionURL = id => `#/s/${encodeURIComponent(id)}`;
const watchURL = (id, part) => `${sessionURL(id)}/watch/${encodeURIComponent(part)}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// the lesson is the Quick parts; sessions from before that only have Full ones
const lessonVersion = s => (partsIn(s, 'quick').length || !partsIn(s, 'full').length ? 'quick' : 'full');
// the version the user was last watching in this session
const currentVersion = s => {
  const p = (s.parts || []).find(p => p.id === s.progress?.partId);
  return p ? versionOf(p) : lessonVersion(s);
};
function resumePart(s, v = currentVersion(s)) {
  const ready = partsIn(s, v).filter(p => p.status === 'ready');
  const done = new Set(s.progress?.donePartIds || []);
  const last = ready.find(p => p.id === s.progress?.partId && !done.has(p.id));
  return last || ready.find(p => !done.has(p.id)) || null;
}
const watched = (s, parts) => parts.filter(p => (s.progress?.donePartIds || []).includes(p.id)).length;
const statusWords = s => {
  const v = currentVersion(s), parts = partsIn(s, v), done = watched(s, parts);
  if (s.reason === 'needsLogin') return 'Waiting for you to sign in';
  if (s.reason === 'limit') return 'Paused: usage limit reached';
  if (s.reason === 'voice') return 'Paused: the voice is not working';
  if (s.status === 'running') return s.message || 'Building';
  if (s.status === 'paused') return 'Paused';
  if (s.status === 'error') return 'Stopped on a problem';
  if (s.status === 'ready') return `${done} of ${plural(parts.length, 'chapter')} watched`;
  return (s.files || []).length ? 'Not started' : 'No files yet';
};

function shell(...content) {
  return h('div', { class: 'page' },
    h('header', { class: 'bar' },
      h('a', { class: 'brand', href: '#/' }, 'Study Portal'),
      h('button', { class: 'ctl', type: 'button', 'aria-label': 'Light or dark', title: 'Light or dark', onclick: () => window.toggleTheme() }, icon('theme'))),
    h('main', {}, content));
}

const notesBox = (id, label, attrs) => [h('label', { for: id }, label),
  h('textarea', { id, rows: 3, maxlength: 4000, dir: 'auto', 'data-k': id, ...attrs })];

const errorLine = () => h('p', { class: 'error', role: 'alert', hidden: true });
const showError = (el, e) => { el.textContent = e.message || String(e); el.hidden = false; };

function command(cmd) {
  const b = h('button', { type: 'button', 'data-k': 'copy:' + cmd, onclick: async () => {
    try { await navigator.clipboard.writeText(cmd); b.textContent = 'Copied'; }
    catch { b.textContent = 'Select the text and copy it'; }
    setTimeout(() => { b.textContent = 'Copy'; }, 2000);
  } }, 'Copy');
  return h('div', { class: 'cmd' }, h('code', {}, cmd), b);
}

function banners(health, s, recheck) {
  const out = [];
  const banner = (cls, title, text, ...more) => out.push(h('div', { class: 'banner ' + cls }, h('strong', {}, title), h('p', {}, text), more));
  const again = () => h('button', { type: 'button', 'data-k': 'recheck', onclick: recheck }, 'Check again');
  if (health?.claude === 'missing') banner('stop', 'Connect Claude Code', 'Lessons are written by Claude Code on your own account, and it is not installed yet. Open Terminal, install it, then sign in.', command('curl -fsSL https://claude.ai/install.sh | bash'), command('claude auth login'), again());
  else if (health?.claude === 'needsLogin' || (s?.reason === 'needsLogin' && health?.claude !== 'ok')) banner('stop', 'Connect Claude Code', 'Lessons are written by Claude Code on your own account. Open Terminal, run this and sign in.', command('claude auth login'), again());
  else if (s?.reason === 'needsLogin') banner('warn', 'Claude Code is connected', 'Press Resume to carry on.');
  else if (health?.claude === 'ok' && !s) out.push(h('p', { class: 'connected' }, 'Connected to Claude Code'));
  if (s?.reason === 'limit') banner('stop', 'Your Claude usage limit is reached', (s.message ? s.message + ' ' : '') + 'Everything made so far is saved. Press Resume after the limit resets.');
  if (s?.reason === 'voice') banner('stop', 'The voice stopped working', s.message || 'Recording is paused. Set the voice up again, then press Resume.', command('bash tts/setup.sh'));
  else if (health?.voice === 'missing') banner('warn', 'The voice is not installed', `Lessons cannot be recorded without it. In Terminal, in the study-portal folder, run this${s ? ', then press Resume' : ''}.`, command('bash tts/setup.sh'));
  return out;
}

/* ---------- home ---------- */
function home() {
  let alive = true;
  const alerts = h('div', {});
  const list = h('ul', { class: 'sessions' });
  const err = errorLine();
  const name = h('input', { type: 'text', id: 'newname', placeholder: 'Operations Research, week 3', maxlength: 120, dir: 'auto', autocomplete: 'off' });
  const [notesLabel, notes] = notesBox('newnotes', 'Weak spots or anything to explain specially? (optional)', { placeholder: 'I never get why LZW decoding can rebuild the dictionary' });
  const create = h('form', { class: 'create', onsubmit: async e => {
    e.preventDefault();
    try {
      const s = await api('POST', '/api/sessions', { title: name.value.trim() || 'Untitled session', notes: notes.value });
      location.hash = sessionURL(s.id);
    } catch (x) { showError(err, x); }
  } }, h('label', { for: 'newname' }, 'What do you want to learn?'), h('div', {}, name, h('button', { class: 'primary' }, 'New session')), notesLabel, notes);

  root.replaceChildren(shell(
    alerts,
    h('section', { class: 'hero' }, h('h1', {}, 'Drop your lectures. Watch them explained.'),
      h('ol', { class: 'flow' }, ['New session', 'Add files', 'Press Start', 'Watch and listen'].map(t => h('li', {}, t))), create, err),
    h('section', {}, h('h2', {}, 'Your sessions'), list)));

  async function load() {
    try {
      const data = await api('GET', '/api/sessions');
      const sessions = Array.isArray(data) ? data : data.sessions || [];
      if (!alive) return;
      swap(list, ...(sessions.length ? sessions.map(card) : [h('li', { class: 'none' }, 'Nothing yet. Name your first session above.')]));
    } catch (x) { showError(err, x); }
  }
  function card(s) {
    const part = resumePart(s);
    const parts = partsIn(s, currentVersion(s)), done = watched(s, parts);
    return h('li', {},
      h('a', { class: 'name', 'data-k': 'name:' + s.id, href: sessionURL(s.id) }, h('span', { dir: 'auto' }, s.title), h('small', {}, statusWords(s))),
      h('div', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${parts.length ? done / parts.length * 100 : 0}%` })),
      part ? h('a', { class: 'button primary', 'data-k': 'go:' + s.id, href: watchURL(s.id, part.id) }, done || s.progress?.partId ? 'Continue' : 'Watch') : h('a', { class: 'button', 'data-k': 'go:' + s.id, href: sessionURL(s.id) }, 'Open'),
      h('button', { type: 'button', class: 'quiet', 'data-k': 'del:' + s.id, onclick: async () => {
        if (!confirm(`Move "${s.title}" to the trash folder?`)) return;
        try { await api('DELETE', sid(s.id)); load(); } catch (x) { showError(err, x); }
      } }, 'Delete'));
  }
  load();
  const check = fresh => api('GET', `/api/health${fresh === true ? '?fresh=1' : ''}`).then(x => alive && swap(alerts, ...banners(x, null, () => check(true)))).catch(x => showError(err, x));
  check();
  const poll = setInterval(load, 5000);
  return () => { alive = false; clearInterval(poll); };
}

/* ---------- session ---------- */
function sessionPage(id) {
  let s = null, health = null, alive = true, uploading = [];
  const err = errorLine();
  const alerts = h('div', {});
  const name = h('input', { class: 'title', 'aria-label': 'Session name', dir: 'auto', maxlength: 120, onchange: () => run(() => api('PATCH', sid(id), { title: name.value.trim() || s.title })) });
  const picker = h('input', { type: 'file', multiple: true, hidden: true, accept: '.pdf,.pptx,.docx,.txt,.md,image/*', onchange: () => { upload([...picker.files]); picker.value = ''; } });
  const paste = h('textarea', { rows: 3, placeholder: 'Or paste text here: an exam, notes, a question list', 'aria-label': 'Paste text', dir: 'auto' });
  const drop = h('section', { class: 'drop' },
    h('p', { class: 'big' }, 'Drop files here'),
    h('p', {}, 'PDF, slides, Word, images, text. You can also press ⌘V to paste a screenshot or text.'),
    h('button', { type: 'button', onclick: () => picker.click() }, 'Choose files'), picker,
    h('div', { class: 'pastebox' }, paste, h('button', { type: 'button', onclick: () => {
      if (!paste.value.trim()) return paste.focus();
      upload([new File([paste.value], `pasted-${Date.now()}.txt`)]); paste.value = '';
    } }, 'Add text')));
  const files = h('ul', { class: 'files' });
  const [notesLabel, notes] = notesBox('notes', 'Weak spots or anything to explain specially? (optional)', { onchange: () => run(() => api('PATCH', sid(id), { notes: notes.value })) });
  const [askLabel, question] = notesBox('ask', 'Still unclear? Say what, and get one more chapter on it.', {});
  // outside the redrawn lesson, or every update would take the cursor out of it
  const askForm = h('form', { class: 'explain', hidden: true, onsubmit: async e => {
    e.preventDefault();
    if (!question.value.trim()) return question.focus();
    if (await run(() => api('POST', sid(id) + '/explain', { request: question.value }))) question.value = '';
  } }, askLabel, question, h('button', { 'data-k': 'explain' }, 'Explain it again'));
  const action = h('div', { class: 'action' });
  const lesson = h('div', {});

  root.replaceChildren(shell(alerts, name, err,
    h('div', { class: 'cols' },
      h('div', {}, drop, files, h('div', { class: 'notes' }, notesLabel, notes), action),
      h('div', {}, lesson, askForm))));

  async function run(fn) {
    err.hidden = true;
    try { const r = await fn(); if (r?.id === id) update(r); return true; }
    catch (x) { showError(err, x); return false; }
  }
  const refresh = () => run(() => api('GET', sid(id)));

  const start = body => run(() => api('POST', sid(id) + '/start', body));

  async function upload(list) {
    for (const f of list) {
      if (f.size > 200 * 1024 * 1024) { showError(err, new Error(`${f.name} is over 200 MB. Split it and add the pieces.`)); continue; }
      uploading.push(f.name); render();
      await run(async () => { await api('PUT', `${sid(id)}/files?name=${encodeURIComponent(f.name)}`, f); });
      uploading.splice(uploading.indexOf(f.name), 1);
      await refresh();
    }
  }

  function update(next) { if (!alive) return; s = next; render(); }

  function render() {
    if (!s) return;
    if (document.activeElement !== name) name.value = s.title;
    if (document.activeElement !== notes) notes.value = s.notes || '';
    document.title = `${s.title} · Study Portal`;
    swap(alerts, ...banners(health, s, () => check(true)));
    const all = s.files || [];
    const unread = all.filter(f => f.status !== 'read' && f.status !== 'error');
    swap(files,
      ...all.map(f => h('li', {},
        h('span', { class: 'fname', dir: 'auto' }, f.name),
        h('small', { class: f.error ? 'bad' : '' }, f.error ? `${f.error} Export it as PDF and add it again.` : f.status === 'read' ? `Read, ${plural(f.pages, 'page')}` : f.pages ? `Opened, ${plural(f.pages, 'page')}` : 'Waiting'),
        f.status !== 'read' && s.status !== 'running' ? h('button', { type: 'button', class: 'quiet', 'data-k': 'rm:' + f.name, 'aria-label': `Remove ${f.name}`, onclick: () => run(async () => { await api('DELETE', `${sid(id)}/files/${encodeURIComponent(f.name)}`); await refresh(); }) }, 'Remove') : null)),
      ...uploading.map(n => h('li', {}, h('span', { class: 'fname' }, n), h('small', {}, 'Uploading'))));

    // no body = carry on with whatever was running
    const startBtn = (label, body) => h('button', { type: 'button', class: 'primary start', 'data-k': 'action', disabled: !all.length || uploading.length > 0, onclick: () => start(body) }, label);
    const running = s.status === 'running';
    const building = partsIn(s, lessonVersion(s));
    const ready = building.filter(p => p.status === 'ready').length;
    swap(action, ...[
      running ? h('div', { class: 'building', role: 'status' },
        h('p', {}, s.message || 'Working'),
        h('div', { class: `meter${building.length ? '' : ' busy'}` }, h('i', { style: building.length ? `width:${Math.max(4, ready / building.length * 100)}%` : null })),
        h('small', {}, ready ? `${ready} of ${plural(building.length, 'chapter')} ready. You can watch now.` : 'This takes a few minutes. You can leave this page.'),
        h('button', { type: 'button', 'data-k': 'action', onclick: () => run(() => api('POST', sid(id) + '/pause')) }, 'Pause')) : null,
      !running && s.status === 'paused' ? startBtn('Resume', {}) : null,
      !running && s.status === 'error' ? h('p', { class: 'error' }, s.message || 'Something went wrong.') : null,
      !running && s.status === 'error' ? startBtn('Start again', {}) : null,
      !running && s.status === 'new' ? startBtn('Start', { version: 'quick' }) : null,
      !running && s.status === 'new' && !all.length ? h('small', {}, 'Add at least one file, then press Start.') : null,
      s.status === 'ready' && unread.length ? startBtn('Build the new files', { version: 'quick' }) : null,
      s.status === 'ready' && !unread.length ? h('small', {}, 'Have more material? Drop it above. New chapters are added; old ones stay.') : null,
    ].filter(Boolean));

    renderLesson();
  }

  function renderLesson() {
    const v = lessonVersion(s), list = partsIn(s, v);
    const longer = v === 'quick' ? partsIn(s, 'full').filter(p => p.status === 'ready') : [];
    askForm.hidden = v !== 'quick' || !list.length;
    if (!list.length) return swap(lesson);
    const done = new Set(s.progress?.donePartIds || []);
    const words = { planned: 'Waiting', writing: 'Being written', voicing: 'Recording voice', error: 'Failed' };
    const next = resumePart(s, v);
    const first = next || list.find(p => p.status === 'ready');
    const min = minutesOf(s, v);
    const started = watched(s, list) || list.some(p => p.id === s.progress?.partId);
    const percent = s.versions?.quick?.percent || list.reduce((n, p) => n + (p.percent || 0), 0);
    const more = resumePart(s, 'full') || longer[0];

    const chapter = (p, i) => {
      const inside = [
        h('span', { class: 'num' }, String(i + 1)),
        h('span', { class: 'what' },
          h('strong', { dir: 'auto' }, rich(p.title)),
          p.goal ? h('span', { dir: 'auto' }, rich(p.goal)) : null,
          h('small', {}, [p.status === 'ready' ? `${p.minutes || '?'} min` : words[p.status] || p.status,
            done.has(p.id) ? 'Watched' : null,
            p.exam ? plural(p.exam, 'exam question') : null, p.questions ? plural(p.questions, 'lecture question') : null].filter(Boolean).join(' · ')))];
      return h('li', { class: [p.status === 'ready' ? '' : 'pending', done.has(p.id) ? 'seen' : ''].join(' ').trim() },
        p.status === 'ready' ? h('a', { 'data-k': 'watch:' + p.id, href: watchURL(id, p.id) }, inside) : h('div', {}, inside),
        (p.warnings || []).length ? h('details', {}, h('summary', { 'data-k': 'warn:' + p.id }, 'Worth double-checking'), h('ul', {}, p.warnings.map(w => h('li', { dir: 'auto' }, typeof w === 'string' ? w : w.message || JSON.stringify(w))))) : null,
        p.error ? h('small', { class: 'bad' }, p.error) : null);
    };

    const skipped = s.versions?.quick?.skipped || [];
    swap(lesson, h('section', { class: 'lesson', 'aria-label': 'Lesson' },
      h('div', { class: 'lhead' },
        first ? h('a', { class: 'button primary', 'data-k': 'go', href: watchURL(id, first.id) }, icon('play'), started ? (next ? 'Continue' : 'Watch again') : 'Watch')
          : h('span', { class: 'button', 'aria-disabled': 'true' }, 'Not ready yet'),
        h('p', {}, h('strong', {}, min ? `${min} min` : 'Lesson'), h('small', {}, plural(list.length, 'chapter')))),
      h('ol', { class: 'chapters' }, list.map(chapter)),
      percent ? h('small', { class: 'usage' }, `Making it used about ${percent}% of a 5-hour limit (estimate). Not double-checked against the slides.`) : null,
      skipped.length ? h('details', {},
        h('summary', { 'data-k': 'skipped' }, `Left out of the lesson (${skipped.length})`),
        h('ul', {}, skipped.map(k => h('li', { dir: 'auto' }, h('strong', {}, rich(k.name)), k.why ? h('small', {}, rich(k.why)) : null)))) : null),
    ...(more ? [h('a', { class: 'longer', 'data-k': 'longer', href: watchURL(id, more.id) }, icon('play'), h('span', {}, 'Longer version (older)'), h('small', {}, `${longer.reduce((n, p) => n + (p.minutes || 0), 0)} min`))] : []));
  }

  const onPaste = e => {
    const got = [...(e.clipboardData?.files || [])];
    if (got.length) {
      e.preventDefault();
      upload(got.map(f => (f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now()}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }))));
    } else if (!e.target.closest?.('input, textarea')) {
      const text = e.clipboardData?.getData('text');
      if (text?.trim()) upload([new File([text], `pasted-${Date.now()}.txt`)]);
    }
  };
  const onDrag = e => { e.preventDefault(); drop.classList.add('over'); };
  const onLeave = e => { if (!e.relatedTarget) drop.classList.remove('over'); };
  const onDrop = e => { e.preventDefault(); drop.classList.remove('over'); upload([...(e.dataTransfer?.files || [])]); };
  const handlers = [['paste', onPaste], ['dragover', onDrag], ['dragleave', onLeave], ['drop', onDrop]];
  for (const [k, f] of handlers) addEventListener(k, f);

  let unwatch = () => {};
  refresh().then(() => { if (alive && s) unwatch = watch(id, update); });
  const check = fresh => api('GET', `/api/health${fresh === true ? '?fresh=1' : ''}`).then(x => { health = x; render(); }).catch(() => {});
  check();
  return () => { alive = false; unwatch(); for (const [k, f] of handlers) removeEventListener(k, f); };
}

function route() {
  cleanup();
  if (!location.hash.includes('/watch/') && document.fullscreenElement) document.exitFullscreen();
  const m = location.hash.match(/^#\/s\/([^/]+)(?:\/watch\/([^/]+))?$/);
  document.body.classList.toggle('watching', !!m?.[2]);
  document.title = 'Study Portal';
  const [id, part] = m ? [m[1], m[2]].map(x => x && decodeURIComponent(x)) : [];
  cleanup = part ? mountPlayer(root, id, part) : id ? sessionPage(id) : home();
  scrollTo(0, 0);
}
addEventListener('hashchange', route);
route();
