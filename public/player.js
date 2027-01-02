// Lesson player: steps through a part like a narrated video.
import { h, rich, icon } from './dom.js';
import { api, sid, watch } from './api.js';
import { replay, estimateSeconds, versionOf, partsIn, spokenAt, captionChunks } from './replay.js';
import { buildScene } from './stage.js';

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const store = (k, v) => (v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v));

// one element for the whole visit: Safari only lets an element that the user has started play again
const audio = new Audio();

// narration clock: the audio element when there is audio, a word-count timer when not
function makeClock() {
  let useAudio = false, est = 3, acc = 0, since = null, rate = 1, gen = 0;
  const timer = () => acc + (since == null ? 0 : (performance.now() - since) / 1000 * rate);
  const toTimer = () => { if (!useAudio) return; useAudio = false; if (c.playing) since = performance.now(); };
  audio.onerror = () => audio.getAttribute('src') && toTimer();
  const c = {
    playing: false,
    load(url, seconds) {
      c.pause();
      gen++;
      est = seconds; acc = 0; since = null; useAudio = !!url;
      if (url) { audio.src = url; audio.defaultPlaybackRate = audio.playbackRate = rate; } else audio.removeAttribute('src');
    },
    play(blocked) {
      c.playing = true;
      if (!useAudio) { since = performance.now(); return; }
      audio.playbackRate = rate;
      const mine = gen;
      audio.play().catch(e => {
        if (mine !== gen) return;
        if (e.name === 'NotAllowedError') { c.playing = false; blocked(); } else if (e.name !== 'AbortError') toTimer();
      });
    },
    pause() {
      if (since != null) { acc = timer(); since = null; }
      c.playing = false; audio.pause();
    },
    seek(sec) {
      acc = sec;
      if (since != null) since = performance.now();
      if (useAudio) audio.currentTime = sec;
    },
    setRate(r) { if (since != null) { acc = timer(); since = performance.now(); } rate = r; audio.playbackRate = r; },
    time: () => (useAudio ? audio.currentTime : timer()),
    duration: () => (useAudio && audio.duration > 0 && isFinite(audio.duration) ? audio.duration : est),
    done: () => (useAudio ? audio.ended : timer() >= est),
  };
  return c;
}

export function mountPlayer(root, sessionId, partId) {
  const clock = makeClock();
  // the whole lesson is one timeline: flat = every step of every joined part
  let session, version = 'quick', flat = [], chapters = [], total = 0;
  let idx = 0, phase = 'say', playing = false, scene = null, sceneObj = null, appliedKey = '', endedAt = 0;
  let exact = false, waiting = false, started = false, loading = null;
  let answers = {}, done = new Set(), dead = false, saveTimer, idleTimer;

  const media = src => {
    const m = /^(pages|audio)\/([^/\\]+)$/.exec(String(src || ''));
    return m ? `${sid(sessionId)}/media/${m[1]}/${encodeURIComponent(m[2])}` : '';
  };
  const audioURL = name => (name ? media('audio/' + String(name).split('/').pop()) : '');
  const back = () => h('a', { class: 'button', href: `#/s/${encodeURIComponent(sessionId)}` }, 'Back to session');

  /* ---------- chrome ---------- */
  const btn = (name, label, onclick, extra = {}) => h('button', { class: 'ctl', type: 'button', title: label, 'aria-label': label, onclick, ...extra }, icon(name));
  const sceneHost = h('div', { class: 'scene-host' });
  const captions = h('div', { class: 'captions', dir: 'auto' });
  const tryPanel = h('section', { class: 'try', hidden: true, 'aria-label': 'Your turn' });
  const askPanel = h('aside', { class: 'ask', hidden: true, tabindex: -1, 'aria-label': 'Question' });
  const endCard = h('div', { class: 'endcard', hidden: true });
  const waitNote = h('div', { class: 'waiting', hidden: true, role: 'status' }, 'The next chapter is being made');
  const stage = h('div', { class: 'stage' }, h('div', { class: 'board' }, sceneHost, tryPanel, captions), askPanel, waitNote, endCard);
  const scrub = h('input', { type: 'range', class: 'scrub', min: 0, step: 1, value: 0, 'aria-label': 'Position in the lesson' });
  const segments = h('div', { class: 'segments', 'aria-hidden': 'true' });
  const tip = h('div', { class: 'tip', hidden: true, 'aria-hidden': 'true' });
  const track = h('div', { class: 'track' }, segments, scrub, tip);
  const playBtn = btn('play', 'Play (space)', () => toggle());
  const bigPlay = btn('play', 'Play (space)', () => toggle(), { class: 'bigplay' });
  const nextChapterBtn = btn('chapter', 'Next chapter (shift + right arrow)', () => jumpChapter(chapterAt(idx) + 1));
  const clockText = h('span', { class: 'time' });
  const chapterName = h('span', { dir: 'auto' });
  const chapterBtn = h('button', { class: 'ctl chapterbtn', type: 'button', title: 'Chapters', 'aria-expanded': 'false', onclick: () => openDrawer(drawer.hidden) }, icon('parts'), chapterName);
  const speed = h('select', { class: 'speed', 'aria-label': 'Playback speed', onchange: e => { setSpeed(+e.target.value); if (byPointer) e.target.blur(); } },
    SPEEDS.map(s => h('option', { value: s }, s + '×')));
  let byPointer = false, dragging = false, resumeAfterDrag = false;
  const ccBtn = btn('captions', 'Captions (C)', () => setCaptions(!captionsOn), { 'aria-pressed': 'false' });
  const title = h('div', { class: 'ptitle', dir: 'auto' });
  const source = h('small', { class: 'source' }); // pages this scene came from
  const warnBtn = h('button', { class: 'warnbtn', type: 'button', hidden: true, onclick: () => openDrawer(true) }, 'Check this chapter');
  const drawer = h('nav', { class: 'drawer', hidden: true, 'aria-label': 'Chapters' });
  const problem = h('div', { class: 'player-error', hidden: true, role: 'alert' });
  const el = h('div', { class: 'player' },
    h('div', { class: 'fitbox' }, stage),
    bigPlay,
    h('header', { class: 'top chrome' },
      h('a', { class: 'ctl', href: `#/s/${encodeURIComponent(sessionId)}`, 'aria-label': 'Back to session', title: 'Back to session' }, icon('back')),
      title, warnBtn,
      btn('theme', 'Light or dark', () => window.toggleTheme())),
    h('footer', { class: 'controls chrome' },
      track,
      h('div', { class: 'row' },
        btn('prev', 'Previous step (left arrow)', () => step(-1)), playBtn, btn('next', 'Next step (right arrow)', () => step(1)), nextChapterBtn,
        clockText, chapterBtn, h('span', { class: 'grow' }), speed, ccBtn,
        btn('full', 'Full screen (F)', () => fullscreen()))),
    drawer, problem);
  root.replaceChildren(el);

  let captionsOn = false;
  function setCaptions(on, save = true) {
    captionsOn = on; if (save) store('captions', on ? '1' : '0');
    ccBtn.setAttribute('aria-pressed', String(on));
    stage.classList.toggle('with-captions', on);
    el.classList.toggle('cc', on);
    showCaption(); scene?.fit();
  }
  let chunks = [], chunkText = null, shownChunk = null;
  function showCaption() {
    if (!captionsOn || !flat.length) { captions.replaceChildren(); shownChunk = null; return; }
    const { step: s } = current();
    const text = (phase === 'why' ? s.ask.why : s.say) || '';
    if (text !== chunkText) { chunkText = text; chunks = captionChunks(text); shownChunk = null; }
    const t = started || exact ? clock.time() / clock.duration() : 0;
    const words = chunks.reduce((n, c) => n + c.words.length, 0);
    let now = 0;
    while (now + 1 < words && spokenAt(text, now + 1) <= t) now++;
    const chunk = chunks.findLast(c => c.from <= now);
    if (!chunk) return captions.replaceChildren();
    if (chunk !== shownChunk) {
      shownChunk = chunk;
      captions.replaceChildren(h('p', {}, chunk.words.flatMap(w => [h('span', {}, w.replace(/\$/g, '')), ' '])));
    }
    [...captions.firstChild.children].forEach((sp, i) => {
      sp.classList.toggle('now', chunk.from + i === now);
      sp.classList.toggle('later', chunk.from + i > now);
    });
  }
  function setSpeed(s) { speed.value = s; store('speed', s); clock.setRate(s); scene?.setRate(s); }
  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {}));

  function scaleStage() {
    const k = Math.min(el.clientWidth / 1600, el.clientHeight / 900);
    stage.style.transform = `translate(-50%, -50%) scale(${k})`;
  }
  const ro = new ResizeObserver(scaleStage);
  ro.observe(el);

  /* ---------- playback ---------- */
  const current = () => flat[idx];
  const narration = () => {
    const s = current().step;
    return phase === 'why'
      ? [audioURL(s.whyAudio), s.whyDuration || estimateSeconds(s.ask.why)]
      : [audioURL(s.audio), s.duration || estimateSeconds(s.say)];
  };
  function loadClock() {
    clock.load(...narration());
    endedAt = 0;
  }

  const frac = () => {
    if (phase !== 'say') return 1;
    const t = clock.time();
    return playing || exact || t > 0 ? Math.min(1, t / clock.duration()) : 1;
  };
  const stateAt = t => replay(current().scene, current().i, t);
  function draw(instant) {
    const t = frac();
    const acts = current().step.do || [];
    const key = acts.filter(a => (a.at || 0) <= t).length + '';
    if (key !== appliedKey || instant) { appliedKey = key; scene.apply(stateAt(t), instant); }
  }

  // at: fraction of the step to start from (seeking)
  function goto(n, { animate = false, at = null } = {}) {
    if (!flat.length) return;
    const prev = idx;
    idx = Math.max(0, Math.min(flat.length - 1, n));
    phase = 'say'; clearEnd(); closeAsk();
    loadClock();
    exact = at != null;
    if (exact) clock.seek(at * clock.duration());
    const sequential = !exact && (animate || idx === prev + 1);
    const fresh = sceneObj !== current().scene;
    if (fresh) {
      sceneObj = current().scene;
      source.textContent = sceneObj.source ? `Source: ${sceneObj.source} · not double-checked` : '';
      scene = buildScene(sceneObj, { mediaURL: media, onResize: () => scene?.fit() });
      scene.setRate(+speed.value);
      sceneHost.replaceChildren(scene.el);
      scene.fit();
    }
    scene.hold(false);
    appliedKey = '';
    if (playing && sequential) {
      // on the same board the pen just carries on; a new board starts empty
      if (fresh) scene.apply(stateAt(-1), true);
      draw(false);
    } else draw(true);
    showCaption();
    if (playing) clock.play(blocked);
    paintChapter(); paint(); save();
  }

  function blocked() { playing = false; appliedKey = ''; draw(true); paint(); }
  function play() {
    if (!flat.length) return;
    if (!endCard.hidden) { playing = true; return goto(0); }
    if (phase === 'try') return skipTry();
    if (phase === 'ask') return;
    playing = true; started = true;
    if (waiting) return paint();
    scene.hold(false);
    if (phase === 'say' && clock.time() === 0) { scene.apply(stateAt(-1), true); appliedKey = ''; }
    if (clock.done()) return advance();
    clock.play(blocked);
    draw(false); paint();
  }
  function pause() { playing = false; clock.pause(); scene?.hold(true); paint(); save(); }
  const toggle = () => (phase === 'try' ? skipTry() : playing ? pause() : play());
  function step(d) {
    if (d > 0 && phase === 'try') return skipTry();
    started = true;
    goto(idx + d, { animate: d > 0 });
  }

  function advance() {
    const c = current();
    if (phase === 'say' && c.step.ask) return c.step.ask.kind === 'try' ? openTry() : openAsk();
    if (flat[idx + 1]?.part !== c.part) done.add(c.part.id);
    if (idx < flat.length - 1) return goto(idx + 1, { animate: true });
    finish();
  }

  // silence after a step: longer when the teacher lets something sink in or wipes the board
  const restAfter = () => {
    const c = flat[idx];
    if (c.scene.layout !== 'board') return 450;
    return c.step.pause ? 2200 : flat[idx + 1]?.scene !== c.scene ? 1500 : 750;
  };
  const tick = setInterval(() => {
    if (dead || !playing || waiting || phase === 'ask' || phase === 'try' || !endCard.hidden) return;
    draw(false); paintTime(); showCaption();
    if (!clock.done()) return;
    endedAt ||= performance.now();
    if (performance.now() - endedAt > restAfter() / +speed.value) { endedAt = 0; advance(); }
  }, 50);

  /* ---------- try it yourself ---------- */
  function openTry() {
    const { ask } = current().step;
    clock.pause(); phase = 'try';
    const go = h('button', { type: 'button', class: 'primary', onclick: () => skipTry() }, 'Show me');
    tryPanel.replaceChildren(h('div', {}, h('small', {}, 'Your turn'), h('p', { dir: 'auto' }, rich(ask.question))), go);
    tryPanel.hidden = false; stage.classList.add('trying'); scene.fit();
    go.focus({ preventScroll: true });
    wake(); paint(); save();
  }
  function skipTry() {
    const c = current();
    answers[`${c.part.id}/${c.step.id}`] = 'shown';
    phase = 'say'; playing = true; closeAsk();
    if (flat[idx + 1]?.part !== c.part) done.add(c.part.id);
    if (idx < flat.length - 1) return goto(idx + 1, { animate: true });
    finish();
  }

  /* ---------- questions ---------- */
  // widen, then shrink the type, until the question panel needs no scrolling (never below 20px)
  function fitAsk() {
    for (const [width, px] of [[540, 26], [640, 26], [640, 23], [720, 22], [720, 20]]) {
      askPanel.style.width = width + 'px'; askPanel.style.fontSize = px + 'px';
      if (askPanel.scrollHeight <= askPanel.clientHeight) break;
    }
    scene.fit();
  }

  function openAsk() {
    const { ask } = current().step;
    clock.pause(); phase = 'ask';
    const kind = ask.kind || (ask.options?.length ? 'choice' : 'reveal');
    const src = ask; // file and page are added by the writer stage
    const options = kind === 'choice' ? h('ol', { class: 'options' }, ask.options.map((o, i) =>
      h('li', {}, h('button', { type: 'button', class: 'option', onclick: () => answer(i) }, h('b', {}, String(i + 1)), h('span', { dir: 'auto' }, rich(o)))))) : null;
    askPanel.replaceChildren(
      ask.exam || ask.from === 'lecture' ? h('div', { class: ask.exam ? 'exam' : 'exam plain' }, ask.exam ? icon('star') : null, h('span', {}, ask.exam ? 'Exam question' : 'Question from your lecture'),
        src.file ? h('small', { dir: 'auto' }, `${src.file}${src.page ? ', page ' + src.page : ''}`) : null) : h('div', { class: 'exam plain' }, 'Your turn'),
      h('h3', { dir: 'auto' }, rich(ask.question)),
      options || h('div', { class: 'think' }, h('p', {}, 'Work it out first.'), h('button', { type: 'button', class: 'primary reveal', onclick: () => answer('shown') }, 'Show the answer')),
      h('div', { class: 'verdict', role: 'status' }));
    askPanel.hidden = false; stage.classList.add('asking'); fitAsk();
    askPanel.focus({ preventScroll: true }); // not an option: a stray Space must not answer
    wake(); paint(); save();
  }

  function answer(choice) {
    if (phase !== 'ask') return;
    const { step: s } = current(), { ask } = s;
    answers[`${current().part.id}/${s.id}`] = choice;
    phase = 'why';
    const buttons = [...askPanel.querySelectorAll('.option')];
    buttons.forEach((b, i) => {
      b.disabled = true;
      if (i === ask.correct) { b.classList.add('right'); b.append(h('em', {}, 'Correct')); }
      else if (i === choice) { b.classList.add('wrong'); b.append(h('em', {}, 'Your pick')); }
    });
    askPanel.querySelector('.think')?.remove();
    askPanel.querySelector('.verdict').replaceChildren(
      buttons.length ? h('strong', { class: choice === ask.correct ? 'good' : 'bad' }, choice === ask.correct ? 'Right.' : 'Not this one.') : '',
      h('p', { dir: 'auto' }, rich(ask.why)),
      ask.answerFromSource === false ? h('small', {}, 'Worked out by the AI teacher') : '',
      h('button', { type: 'button', class: 'primary', onclick: () => { playing = true; advance(); } }, 'Continue'));
    fitAsk();
    loadClock(); playing = true; started = true; clock.play(blocked);
    askPanel.querySelector('.verdict button').focus(); // scrolls to it if the explanation is very long
    showCaption(); paint(); save();
  }

  function closeAsk() {
    if (askPanel.hidden && tryPanel.hidden) return;
    askPanel.hidden = tryPanel.hidden = true; stage.classList.remove('asking', 'trying');
    scene?.fit();
  }


  /* ---------- end of lesson ---------- */
  function clearEnd() { endCard.hidden = true; waiting = false; waitNote.hidden = true; }
  function finish() {
    clock.pause(); closeAsk();
    if (session.status === 'running') { waiting = true; waitNote.hidden = false; save(); return paint(); }
    playing = false; save();
    showEnd();
  }
  function showEnd() {
    waiting = false; waitNote.hidden = true; playing = false;
    endCard.replaceChildren(
      h('p', {}, 'That was the whole lesson'),
      h('h2', { dir: 'auto' }, session.title),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => { playing = true; goto(0); } }, 'Watch again'), back()));
    endCard.hidden = false; wake(); paint();
  }

  /* ---------- joining parts ---------- */
  function addPart(part) {
    const first = flat.length, start = total;
    part.scenes.forEach((sc, sceneIndex) => sc.steps.forEach((s, i) => {
      const dur = s.duration || estimateSeconds(s.say);
      flat.push({ part, scene: sc, sceneIndex, step: s, i, start: total, dur });
      total += dur;
    }));
    if (flat.length > first) chapters.push({ part, first, start, dur: total - start });
    scrub.max = Math.round(total * 10);
    segments.replaceChildren(...chapters.map(c => h('span', { style: `width:${c.dur / total * 100}%` }, h('b', {}, h('i', {})))));
  }
  // parts that are ready, in order, and after the last one already joined; a running build never skips ahead
  function nextReady() {
    const all = partsIn(session, version);
    const last = chapters.at(-1)?.part.id;
    for (const p of all.slice(all.findIndex(p => p.id === last) + 1)) {
      if (p.status === 'ready' && !flat.some(f => f.part.id === p.id)) return p;
      if (session.status === 'running' && version === 'quick' && p.status !== 'error' && p.status !== 'ready') return null;
    }
    return null;
  }
  function loadMore() {
    loading ||= (async () => {
      let added = false;
      for (let p; !dead && (p = nextReady());) {
        const part = await api('GET', `${sid(sessionId)}/parts/${encodeURIComponent(p.id)}`);
        if (dead) return false;
        const before = chapters.length;
        addPart({ ...part, id: p.id, title: p.title || part.title });
        if (chapters.length === before) break;
        added = true;
      }
      return added;
    })().finally(() => { loading = null; });
    return loading;
  }
  // the proofreader replaced boards in a chapter already on the timeline: fetch it and carry on from the same step
  async function reloadFixed() {
    const stale = chapters.filter(c => (session.parts.find(p => p.id === c.part.id)?.rev ?? 0) !== (c.part.rev ?? 0));
    if (!stale.length) return;
    const fresh = new Map();
    for (const { part } of stale) fresh.set(part.id, { ...await api('GET', `${sid(sessionId)}/parts/${encodeURIComponent(part.id)}`), id: part.id, title: part.title });
    if (dead) return;
    const at = current(), parts = chapters.map(c => fresh.get(c.part.id) ?? c.part);
    flat = []; chapters = []; total = 0;
    parts.forEach(addPart);
    const same = flat.findIndex(f => f.scene.id === at.scene.id && f.i === at.i);
    const n = same >= 0 ? same : Math.max(0, flat.findIndex(f => f.scene.id === at.scene.id));
    if (fresh.has(at.part.id)) goto(n); else { idx = n; paintChapter(); paintTime(); }
  }
  async function onSession(s) {
    session = s;
    await reloadFixed().catch(() => {});
    if (dead) return;
    const added = await loadMore().catch(() => false);
    if (dead) return;
    if (added) {
      paintChapter(); paintTime();
      if (!drawer.hidden) openDrawer(true);
    }
    if (waiting && flat.length > idx + 1) {
      waiting = false; waitNote.hidden = true;
      done.add(current().part.id);
      goto(idx + 1, { animate: true });
    } else if (waiting && session.status !== 'running') showEnd();
    else if (added && !endCard.hidden) { clearEnd(); goto(idx + 1); }
  }

  /* ---------- paint ---------- */
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const chapterAt = n => chapters.findLastIndex(c => c.first <= n);
  const jumpChapter = n => { if (chapters[n]) { started = true; goto(chapters[n].first); } };
  const now = () => current().start + (phase === 'say' ? Math.min(1, clock.time() / clock.duration()) : 1) * current().dur;
  function paintChapter() {
    const n = chapterAt(idx), c = chapters[n];
    if (!c) return;
    chapterName.replaceChildren(...rich(c.part.title));
    chapterBtn.setAttribute('aria-label', `Chapters. Now: ${c.part.title}`);
    title.replaceChildren(h('small', {}, `${session.title}${version === 'full' && partsIn(session, 'quick').length ? ' · longer version' : ''} · chapter ${n + 1} of ${chapters.length}`), h('span', {}, rich(c.part.title)), source);
    document.title = `${c.part.title} · Study Portal`;
    nextChapterBtn.disabled = !chapters[n + 1];
    warnBtn.hidden = !(c.part.warnings || []).length;
  }
  function paintTime() {
    if (!flat.length) return;
    const t = now();
    if (!dragging) scrub.value = Math.round(t * 10);
    scrub.style.setProperty('--at', t / total);
    [...segments.children].forEach((seg, i) => {
      const c = chapters[i];
      seg.firstChild.firstChild.style.width = Math.max(0, Math.min(1, (t - c.start) / c.dur)) * 100 + '%';
    });
    scrub.setAttribute('aria-valuetext', `${mmss(t)} of ${mmss(total)}, chapter ${chapters[chapterAt(idx)].part.title}`);
    clockText.textContent = `${mmss(t)} / ${mmss(total)}`;
  }
  function paint() {
    const running = playing && phase !== 'ask' && phase !== 'try';
    playBtn.replaceChildren(icon(running ? 'pause' : 'play'));
    playBtn.setAttribute('aria-label', running ? 'Pause (space)' : 'Play (space)');
    bigPlay.hidden = playing || started || phase !== 'say' || !endCard.hidden || !flat.length;
    el.classList.toggle('playing', playing);
    paintTime();
    if (!playing) wake();
  }

  function wake() {
    el.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (playing && phase !== 'ask' && phase !== 'try' && drawer.hidden && !el.querySelector('.chrome:hover, .chrome :focus-visible')) el.classList.add('idle');
      else if (playing) wake();
    }, 2500);
  }

  function openDrawer(open) {
    drawer.hidden = !open;
    chapterBtn.setAttribute('aria-expanded', String(open));
    if (!open) return wake();
    const n = chapterAt(idx);
    const warnings = chapters[n]?.part.warnings || [];
    drawer.replaceChildren(
      h('h2', {}, 'Chapters'),
      ...(warnings.length ? [h('div', { class: 'warnings' }, h('strong', {}, 'Worth double-checking in this chapter'), h('ul', {}, warnings.map(w => h('li', { dir: 'auto' }, typeof w === 'string' ? w : w.message || JSON.stringify(w)))))] : []),
      h('ol', {}, partsIn(session, version).filter(p => version === 'quick' || p.status === 'ready').map(p => {
        const i = chapters.findIndex(c => c.part.id === p.id), c = chapters[i];
        return h('li', {}, h('button', {
          type: 'button', disabled: !c, 'aria-current': c && i === n ? 'true' : null,
          onclick: () => { openDrawer(false); jumpChapter(i); },
        }, h('span', { dir: 'auto' }, rich(p.title)), h('small', {}, c ? mmss(c.start) : session.status === 'running' ? 'Being made' : 'Not ready')));
      })));
    drawer.querySelector('[aria-current]')?.focus({ preventScroll: true });
  }

  /* ---------- progress ---------- */
  function progressBody() {
    const c = current();
    return { partId: c.part.id, sceneId: c.scene.id, stepId: c.step.id, sceneIndex: c.sceneIndex, stepIndex: c.i, phase: phase === 'try' ? 'ask' : phase, donePartIds: [...done], answers };
  }
  function save(atOnce) {
    if (!flat.length) return;
    clearTimeout(saveTimer);
    const send = () => fetch(sid(sessionId) + '/progress', { method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(progressBody()) }).catch(() => {});
    if (atOnce) send(); else saveTimer = setTimeout(send, 700);
  }

  /* ---------- input ---------- */
  function seekTo(t) {
    started = true;
    const n = Math.max(0, flat.findLastIndex(f => f.start <= t + 1e-6));
    const at = Math.max(0, Math.min(0.999, (t - flat[n].start) / flat[n].dur));
    if (n !== idx || phase !== 'say' || !endCard.hidden || waiting) return goto(n, { at });
    exact = true;
    clock.seek(at * clock.duration());
    // audio that ran to its end (the rest between steps) stays stopped after a seek
    if (playing) clock.play(blocked);
    endedAt = 0;
    draw(true); showCaption(); paint(); save();
  }
  scrub.addEventListener('input', () => seekTo(scrub.value / 10));
  // hold the voice while dragging, carry on from where the thumb is let go
  scrub.addEventListener('pointerdown', () => { dragging = true; resumeAfterDrag = playing; pause(); });
  const drop = () => {
    if (!dragging) return;
    dragging = false;
    tip.hidden = true;
    if (resumeAfterDrag) play();
    paintTime();
  };
  addEventListener('pointerup', drop);
  addEventListener('pointercancel', drop);
  track.addEventListener('pointermove', e => {
    if (!flat.length) return;
    const r = segments.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * total;
    const i = Math.max(0, chapters.findLastIndex(c => c.start <= t));
    tip.replaceChildren(h('strong', { dir: 'auto' }, rich(chapters[i].part.title)), h('span', {}, mmss(t)));
    tip.hidden = false;
    const box = track.getBoundingClientRect();
    tip.style.left = Math.max(0, Math.min(box.width - tip.offsetWidth, e.clientX - box.left - tip.offsetWidth / 2)) + 'px';
    [...segments.children].forEach((seg, n) => seg.classList.toggle('hover', n === i));
  });
  track.addEventListener('pointerleave', () => {
    tip.hidden = true;
    for (const seg of segments.children) seg.classList.remove('hover');
  });
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || !flat.length) return;
    byPointer = false;
    wake();
    // Space and Enter on a focused control belong to that control
    const onControl = e.target.closest?.('button, select, a, summary, .ask, .drawer, .endcard');
    if (phase === 'try' && (e.key === ' ' || e.key === 'Enter') && !onControl) { e.preventDefault(); skipTry(); }
    else if (e.key === ' ') { if (onControl) return; e.preventDefault(); toggle(); }
    else if (e.target.tagName === 'SELECT') return;
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.shiftKey ? jumpChapter(chapterAt(idx) + 1) : step(1); }
    else if (e.key === 'c') setCaptions(!captionsOn);
    else if (e.key === 'f') fullscreen();
    else if (e.key === 'Escape') openDrawer(false);
    else if (phase === 'ask' && /^[1-5]$/.test(e.key)) askPanel.querySelectorAll('.option')[+e.key - 1]?.click();
  }
  addEventListener('keydown', onKey);
  el.addEventListener('pointermove', wake);
  el.addEventListener('pointerdown', () => { byPointer = true; wake(); });
  // a mouse click leaves no focus behind, so Space goes back to play/pause
  el.addEventListener('click', e => { if (e.detail > 0 && !e.target.closest('select')) document.activeElement?.blur(); });
  // a stray click on the board must not skip the try
  sceneHost.addEventListener('click', () => phase !== 'try' && toggle());
  const onHide = () => save(true);
  addEventListener('pagehide', onHide);

  const fail = msg => {
    problem.hidden = false;
    problem.replaceChildren(h('p', {}, msg), back());
  };

  let unwatch = () => {};
  (async () => {
    try {
      session = await api('GET', sid(sessionId));
      version = versionOf(session.parts.find(p => p.id === partId));
      await loadMore();
    } catch (e) { return fail(e.message); }
    if (dead) return;
    if (!flat.length) return fail('This lesson has no steps yet. Open the session and build it again.');
    answers = session.progress?.answers || {};
    done = new Set(session.progress?.donePartIds || []);
    const chapter = chapters.find(c => c.part.id === partId) || chapters[0];
    const p = session.progress;
    // stable step id first, indexes for progress saved without one
    const resume = p?.partId === chapter.part.id && !done.has(p.partId)
      ? flat.findIndex(f => f.part.id === p.partId && (p.stepId ? f.scene.id === p.sceneId && f.step.id === p.stepId : f.sceneIndex === p.sceneIndex && f.i === p.stepIndex))
      : -1;
    setSpeed(+store('speed') || 1);
    setCaptions(!['0', ''].includes(store('captions')), false);
    await document.fonts.ready;
    if (dead) return;
    scaleStage();
    goto(resume >= 0 ? resume : chapter.first);
    unwatch = watch(sessionId, onSession);
  })();

  // used to verify that every scene fits the stage
  window.__player = {
    checkFit: () => chapters.flatMap(c => c.part.scenes.map(sc => {
      const b = buildScene(sc, { mediaURL: media });
      sceneHost.replaceChildren(b.el);
      b.apply(replay(sc, sc.steps.length - 1), true);
      b.fit();
      const r = { partId: c.part.id, ...b.check() };
      sceneHost.replaceChildren(scene.el);
      return r;
    })),
    goto: n => goto(n),
    seek: t => seekTo(t),
    info: () => ({ idx, phase, playing, waiting, steps: flat.length, total, chapters: chapters.map(c => [c.part.id, c.first, c.start]) }),
  };

  return () => {
    if (flat.length) save(true);
    dead = true;
    clock.pause(); clearInterval(tick); clearTimeout(idleTimer);
    removeEventListener('keydown', onKey); removeEventListener('pagehide', onHide);
    removeEventListener('pointerup', drop); removeEventListener('pointercancel', drop);
    audio.onerror = null;
    ro.disconnect(); unwatch(); delete window.__player;
  };
}
