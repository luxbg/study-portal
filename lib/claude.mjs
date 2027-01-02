import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from './children.mjs';

// sonnet at medium keeps a lesson near 1-2% of a Pro plan's 5-hour limit
export const MODEL = 'sonnet', EFFORT = 'medium';
const TIMEOUT = 15 * 60_000;

/** Errors that pause the whole session instead of counting as a failed attempt. */
export class Pause extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

export function claudeBin() {
  const home = path.join(os.homedir(), '.local/bin/claude');
  return process.env.STUDY_CLAUDE_BIN || (fs.existsSync(home) ? home : 'claude');
}
// the user's own subscription login, not whatever this server inherited
export const cleanEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/.test(k)));

export function authStatus() {
  return new Promise(resolve => {
    const child = start(claudeBin(), ['auth', 'status'], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });
    let out = '';
    child.stdout.on('data', d => out += d);
    child.on('error', e => resolve(e.code === 'ENOENT' ? 'missing' : 'needsLogin'));
    child.on('close', () => {
      try { resolve(JSON.parse(out).loggedIn ? 'ok' : 'needsLogin'); } catch { resolve('needsLogin'); }
    });
  });
}

function classify(text, code, status) {
  if (code === 'authentication_failed' || status === 401 ||
      /failed to authenticate|not logged in|please run \/login|claude auth login|invalid api key|authentication_error/i.test(text))
    return new Pause('needsLogin', 'Claude is signed out. Open Terminal, run: claude auth login   then press Resume.');
  if (code === 'rate_limit' || status === 429 || status === 529 ||
      /usage limit|rate.?limit|limit reached|hit your [\w -]*limit|overloaded/i.test(text))
    return new Pause('limit', `Claude usage limit reached. Press Resume later. (${text.slice(0, 200)})`);
  return new Error(`Claude failed: ${text.slice(0, 300) || 'no output'}`);
}

/**
 * One streamed call, plain text. content = Messages API content blocks; onText gets each new piece.
 * No automatic retry: a second call costs as much as the first. Resolves to {text, cost}.
 */
export function ask({ stage, system, content, cwd, signal, onText = () => {}, tools = '' }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    // stream-json input (needed for images) forces stream-json output
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', MODEL, '--effort', EFFORT, '--system-prompt', system,
      '--tools', tools, ...(tools ? ['--allowedTools', tools] : []), '--strict-mcp-config', '--setting-sources', '', '--safe-mode',
      '--disable-slash-commands', '--no-session-persistence'];
    const began = Date.now();
    const child = start(claudeBin(), args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '', text = '', err = '', timedOut = false, firstText, result, code, rejected, thinking = 0, searches = 0;
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(() => { timedOut = true; kill(); }, TIMEOUT);
    signal.addEventListener('abort', kill, { once: true });
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', kill); };
    const read = line => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.type === 'result') result = m;
      if (m.type === 'assistant' && m.error) code = m.error;
      if (m.type === 'rate_limit_event' && m.rate_limit_info?.status === 'rejected') rejected = true;
      // text after a web search starts a new turn: without a break it glues onto the half line before it
      const block = m.type === 'stream_event' ? m.event?.content_block : null;
      if (block?.type === 'tool_use' || block?.type === 'server_tool_use') searches++;
      if (block?.type === 'text' && text && !text.endsWith('\n')) { text += '\n'; onText('\n'); }
      const delta = m.type === 'stream_event' ? m.event?.delta : null;
      if (delta?.type === 'thinking_delta') thinking += (delta.thinking ?? '').length;
      if (delta?.type !== 'text_delta') return;
      firstText ??= Date.now() - began;
      text += delta.text;
      try { onText(delta.text); } catch (e) { log(cwd, { stage, parseError: e.message }); }
    };
    child.stdout.setEncoding('utf8').on('data', d => {
      const lines = (buffer + d).split('\n');
      buffer = lines.pop();
      lines.forEach(read);
    });
    child.stderr.setEncoding('utf8').on('data', d => err = (err + d).slice(-4000));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
    child.on('error', e => { done(); reject(new Pause('needsLogin', `Could not run Claude Code (${e.message}).`)); });
    child.on('close', () => {
      done();
      read(buffer);
      const full = text || String(result?.result ?? '');
      logUsage(cwd, stage, Date.now() - began, result, { firstTextMs: firstText, thinkingChars: thinking, searches });
      if (full) { try { fs.writeFileSync(path.join(cwd, 'last-script.txt'), full); } catch { /* session deleted */ } }
      if (signal.aborted) return reject(new Error('aborted'));
      if (timedOut) return reject(new Error('Claude took longer than 15 minutes'));
      if (!result || result.is_error) {
        const why = String(result?.result || result?.errors?.join(' ') || err || result?.subtype || '');
        return reject(classify(why, rejected ? 'rate_limit' : code, result?.api_error_status));
      }
      resolve({ text: full, cost: result.total_cost_usd ?? 0 });
    });
  });
}

export function log(cwd, entry) {
  try { fs.appendFileSync(path.join(cwd, 'usage.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n'); }
  catch { /* session deleted mid-call */ }
}

function logUsage(cwd, stage, ms, result, extra) {
  const u = result?.usage ?? {};
  log(cwd, {
    stage, model: MODEL, ms, ok: !!result && !result.is_error,
    input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0,
    thinking: u.output_tokens_details?.thinking_tokens, ...extra,
    costUsd: result?.total_cost_usd ?? 0, turns: result?.num_turns ?? 0,
  });
}
