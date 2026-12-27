#!/usr/bin/env node
// Stands in for the claude CLI. Behaviour comes from $STUDY_DATA/fake-mode.
import fs from 'node:fs';
import path from 'node:path';

const at = name => path.join(process.env.STUDY_DATA, name);
const mode = fs.existsSync(at('fake-mode')) ? fs.readFileSync(at('fake-mode'), 'utf8').trim() : 'ok';
if (process.argv[2] === 'auth') { console.log(JSON.stringify({ loggedIn: mode !== 'auth' })); process.exit(0); }

const content = JSON.parse(fs.readFileSync(0, 'utf8')).message.content;
const task = content.at(-1).text;
const stage = task.match(/MODE (\w+)/)[1];
fs.appendFileSync(at('calls.log'), `${stage}\n`);
fs.appendFileSync(at('task.log'), `${task.replace(/\n/g, ' ')}\n`);

const emit = x => console.log(JSON.stringify(x));
const send = text => emit({ type: 'stream_event', event: { delta: { type: 'text_delta', text } } });
const end = (result, is_error = false) => { emit({ type: 'result', is_error, result, usage: {}, total_cost_usd: 0.1 }); process.exit(is_error ? 1 : 0); };

if (mode === 'auth') end('Failed to authenticate: this login reached its time limit', true);
else if (mode === 'hang') setInterval(() => {}, 1000);
else {
  const questions = [...content[0].text.matchAll(/^(q\d+) \(/gm)].map(m => m[1]);
  const part = title => `PART ${title} | Use a queue
SCENE Line | 1:1
table t: Who | Served
| Omar | 1st
work w:
- $n = 1$ ~ $+ 1$
RIGHT
bar b:
- time | wait 0 2 | served 2 5
SAY {t} Think of a line at a shop. {t.1} Omar came first. {w} {b}
SAY How long did Omar wait?
TRY how long Omar waited
${mode === 'forgetful' && stage === 'quick' ? '' : questions.map(q => `EXAM ${q} a | Who leaves first?\nWHY The oldest was there first.`).join('\n')}
SAY So who leaves first?
ASK reveal: Who leaves first?
WHY The oldest one.
`;
  send(`${part(stage === 'repair' ? 'Exam practice' : 'Queues')}`);
  if (mode === 'limit') { send('PART Stacks | Newest first\n'); end('Claude AI usage limit reached', true); }
  if (stage === 'quick') send('SKIP Priority queues | Not asked\n');
  send('END\n');
  end('');
}
