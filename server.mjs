import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import * as store from './lib/store.mjs';
import { startBuild, pauseBuild, isRunning } from './lib/pipeline.mjs';
import { authStatus } from './lib/claude.mjs';
import { voiceStatus } from './lib/tts.mjs';
import { IMAGE_NAME } from './lib/lesson.mjs';
import { killAll } from './lib/children.mjs';

const PORT = Number(process.env.STUDY_PORT) || 4600;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const PUBLIC = path.join(store.ROOT, 'public');
const MAX_UPLOAD = 200 * 1024 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};
const UPLOADS = /\.(pdf|pptx|docx|txt|md|png|jpe?g|gif|webp|heic)$/i;

class Http extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const need = (ok, code, msg) => { if (!ok) throw new Http(code, msg); };

function send(res, code, body) {
  res.writeHead(code, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    need((size += c.length) <= 1e6, 413, 'too large');
    chunks.push(c);
  }
  if (!size) return {};
  let v;
  try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Http(400, 'bad JSON'); }
  need(v && typeof v === 'object' && !Array.isArray(v), 400, 'expected an object');
  return v;
}

const title = v => {
  need(typeof v === 'string' && v.trim() && v.length <= 200, 400, 'title must be 1-200 characters');
  return v.trim();
};
const prose = (v, what) => {
  need(typeof v === 'string' && v.length <= 4000, 400, `${what} must be text up to 4000 characters`);
  return v.trim();
};
function fileName(v) {
  need(typeof v === 'string' && v.length <= 200 && !/[/\\\x00-\x1f\x7f]/.test(v) && !v.startsWith('.'), 400, 'bad file name');
  need(UPLOADS.test(v), 415, 'unsupported file type (pdf, pptx, docx, txt, md, images)');
  return v;
}

function serveFile(req, res, root, rel) {
  const file = path.resolve(root, rel);
  need(file.startsWith(root + path.sep) && !rel.split('/').some(p => p.startsWith('.')), 404, 'not found');
  let stat;
  try { stat = fs.statSync(file); } catch { throw new Http(404, 'not found'); }
  need(stat.isFile(), 404, 'not found');
  const headers = { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-cache' };
  let start = 0, end = stat.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (!m[1]) start = Math.max(0, stat.size - Number(m[2]));
    else { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    if (start > end) {
      res.writeHead(416, { 'content-range': `bytes */${stat.size}` });
      return res.end();
    }
    code = 206;
    headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD' || !stat.size) return res.end();
  pipeline(fs.createReadStream(file, { start, end }), res).catch(() => {});
}

async function upload(req, res, s, url) {
  let name = fileName(url.searchParams.get('name'));
  need(Number(req.headers['content-length'] || 0) <= MAX_UPLOAD, 413, 'file is over 200 MB');
  const dir = path.join(store.dirOf(s.id), 'files');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${randomBytes(6).toString('hex')}.part`);
  let size = 0;
  try {
    await pipeline(req, new Transform({
      transform(c, _, cb) { (size += c.length) > MAX_UPLOAD ? cb(new Http(413, 'file is over 200 MB')) : cb(null, c); },
    }), fs.createWriteStream(tmp));
    need(size > 0, 400, 'empty file');
    const { name: base, ext } = path.parse(name);
    const taken = n => s.files.some(f => f.name.toLowerCase() === n.toLowerCase());
    for (let i = 2; taken(name); i++) name = `${base} (${i})${ext}`;
    fs.renameSync(tmp, path.join(dir, name));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  s.files.push({ id: `f${s.nextFileId++}`, name, size, status: 'uploaded', pages: 0 });
  store.save(s);
  send(res, 200, s);
}

function removeFile(s, name) {
  const f = s.files.find(f => f.name === name);
  need(f, 404, 'no such file');
  need(!isRunning(s), 409, 'pause first');
  const dir = store.dirOf(s.id);
  const inCourse = s.parts.some(p => p.src?.split('+').includes(f.id));
  need(f.status !== 'read' && !inCourse, 409, 'this file was already read');
  fs.rmSync(path.join(dir, 'files', f.name), { force: true });
  const pages = path.join(dir, 'pages');
  if (fs.existsSync(pages))
    for (const p of fs.readdirSync(pages, { recursive: true }))
      if (path.basename(p).startsWith(`${f.id}-`) || p === `${f.id}.json`) fs.rmSync(path.join(pages, p), { force: true });
  s.files.splice(s.files.indexOf(f), 1);
  store.save(s);
}

function saveProgress(s, p) {
  const partIds = new Set(s.parts.map(x => x.id));
  const out = { ...s.progress };
  if (p.partId !== undefined) { need(partIds.has(p.partId), 400, 'unknown partId'); out.partId = p.partId; }
  for (const k of ['sceneIndex', 'stepIndex'])
    if (p[k] !== undefined) { need(Number.isInteger(p[k]) && p[k] >= 0 && p[k] < 1e5, 400, `bad ${k}`); out[k] = p[k]; }
  for (const k of ['sceneId', 'stepId'])
    if (p[k] !== undefined) { need(typeof p[k] === 'string' && /^[\w-]{1,80}$/.test(p[k]), 400, `bad ${k}`); out[k] = p[k]; }
  if (p.phase !== undefined) { need(['say', 'ask', 'why'].includes(p.phase), 400, 'bad phase'); out.phase = p.phase; }
  if (p.donePartIds !== undefined) {
    need(Array.isArray(p.donePartIds), 400, 'bad donePartIds');
    out.donePartIds = [...new Set(p.donePartIds.filter(id => partIds.has(id)))];
  }
  if (p.answers !== undefined) {
    need(p.answers && typeof p.answers === 'object' && !Array.isArray(p.answers) && JSON.stringify(p.answers).length < 1e5, 400, 'bad answers');
    out.answers = p.answers;
  }
  s.progress = out;
  store.save(s);
}

let health = { at: 0, claude: null };
async function route(req, res) {
  need(HOSTS.includes(req.headers.host), 403, 'forbidden host');
  const origin = req.headers.origin;
  need(!origin || HOSTS.some(h => origin === `http://${h}`), 403, 'forbidden origin');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'");

  const url = new URL(req.url, `http://${req.headers.host}`);
  let parts;
  try { parts = url.pathname.split('/').slice(1).map(decodeURIComponent); } catch { throw new Http(400, 'bad URL'); }
  const m = req.method;

  if (parts[0] !== 'api') {
    need(m === 'GET' || m === 'HEAD', 405, 'method not allowed');
    return serveFile(req, res, PUBLIC, parts.join('/') || 'index.html');
  }
  const [, res1, id, sub, ...rest] = parts;
  if (res1 === 'health' && m === 'GET') {
    if (Date.now() - health.at > 10_000 || url.searchParams.has('fresh')) health = { at: Date.now(), claude: authStatus() };
    return send(res, 200, { api: 2, claude: await health.claude, voice: voiceStatus() });
  }
  need(res1 === 'sessions', 404, 'not found');
  if (!id) {
    if (m === 'GET') return send(res, 200, store.all());
    need(m === 'POST', 405, 'method not allowed');
    const b = await body(req);
    const language = b.language ?? 'en';
    need(typeof language === 'string' && /^[a-z]{2}$/.test(language), 400, 'bad language');
    const notes = prose(b.notes ?? '', 'notes');
    const made = store.create(title(b.title), language);
    if (notes) { made.notes = notes; store.save(made); }
    return send(res, 200, made);
  }
  const s = store.get(id);
  need(s, 404, 'no such session');

  if (!sub) {
    if (m === 'GET') return send(res, 200, s);
    if (m === 'PATCH') {
      const b = await body(req);
      if (b.notes !== undefined) s.notes = prose(b.notes, 'notes');
      if (b.title !== undefined || b.notes === undefined) s.title = title(b.title);
      store.save(s);
      return send(res, 200, s);
    }
    need(m === 'DELETE', 405, 'method not allowed');
    await pauseBuild(s);
    store.trash(s);
    return send(res, 200, { ok: true });
  }
  if (sub === 'files' && m === 'PUT' && !rest.length) return upload(req, res, s, url);
  if (sub === 'files' && m === 'DELETE' && rest.length === 1) { removeFile(s, rest[0]); return send(res, 200, s); }
  if (sub === 'start' && m === 'POST') {
    need(s.files.length, 400, 'add a file first');
    const { version } = await body(req);
    need(version === undefined || version === 'quick', 400, 'there is one lesson now: version must be "quick" or left out');
    startBuild(s);
    return send(res, 200, s);
  }
  if (sub === 'explain' && m === 'POST') {
    need(s.parts.some(p => p.version === 'quick'), 400, 'there is no lesson to add to yet; lessons made by an old version cannot be added to');
    const request = prose((await body(req)).request ?? '', 'request');
    need(request, 400, 'say what to explain');
    need((s.explain?.length ?? 0) < 5, 409, 'five requests are already waiting');
    (s.explain ||= []).push(request);
    startBuild(s);
    return send(res, 200, s);
  }
  if (sub === 'pause' && m === 'POST') { await pauseBuild(s); return send(res, 200, s); }
  if (sub === 'progress' && m === 'PATCH') { saveProgress(s, await body(req)); return send(res, 200, s); }
  if (sub === 'events' && m === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    const push = x => res.write(`data: ${JSON.stringify(x)}\n\n`);
    push(s);
    const off = store.subscribe(s.id, push);
    const beat = setInterval(() => res.write(': ping\n\n'), 20_000);
    res.on('close', () => { off(); clearInterval(beat); });
    return;
  }
  if (sub === 'parts' && m === 'GET' && rest.length === 1) {
    need(s.parts.some(p => p.id === rest[0]), 404, 'no such part');
    return serveFile(req, res, path.join(store.dirOf(s.id), 'parts'), `${rest[0]}.json`);
  }
  if (sub === 'media' && (m === 'GET' || m === 'HEAD') && rest.length === 2) {
    const [kind, name] = rest;
    const ok = kind === 'audio' ? /^[a-f0-9]+\.mp3$/.test(name)
      : kind === 'pages' && IMAGE_NAME.test(name);
    need(ok, 404, 'not found');
    return serveFile(req, res, path.join(store.dirOf(s.id), kind), name);
  }
  need(false, 404, 'not found');
}

store.loadAll();
const server = http.createServer((req, res) => {
  route(req, res).catch(e => {
    if (!(e instanceof Http)) console.error(e);
    if (res.headersSent) return res.destroy();
    req.resume(); // drain so the client sees the answer
    send(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: e instanceof Http ? e.message : 'server error' });
  });
});
server.requestTimeout = 0; // large uploads
server.listen(PORT, '127.0.0.1', () => console.log(`Study portal: http://localhost:${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { killAll(); process.exit(0); });
