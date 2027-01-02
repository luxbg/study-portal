// Pages -> the prompt's material: page text, contact sheets, exam questions.
export const isExam = name => /exam|quiz|mid-?term|final|past.?paper|\btest\b|question/i.test(name);

/** Exam file pages -> [{text, options, correct?, note, answerFromSource, uncertain, page}] */
export function parseQuestions(pages) {
  const lines = pages.flatMap(p => p.text.split('\n').map(t => ({ t: t.trim(), page: p.page })));
  const style = [/^Question\b.{0,160}?:\s*(?=[A-Z])/i, /^Q\s*\d+\s*[.):]\s*/i, /^\d{1,3}\s*[.)]\s+/].find(re => lines.some(l => re.test(l.t)));
  if (!style) return [];
  const out = [];
  let q = null, at = 'text';
  for (const { t, page } of lines) {
    if (!t) continue;
    let m;
    if (style.test(t)) { out.push(q = { text: t.replace(style, ''), options: [], note: '', page }); at = 'text'; }
    else if (!q) continue;
    else if ((m = t.match(/^\(?([a-eA-E])\s*[).]\s*(.+)/)) && at !== 'note') { q.options.push(m[2]); at = 'option'; }
    else if (/^(student|answer|ans\b|correct|uncertain|note|key\b|model answer)/i.test(t) || at === 'note') { q.note += (q.note && ' ') + t; at = 'note'; }
    else if (at === 'option') q.options[q.options.length - 1] += ` ${t}`;
    else q.text += `${q.text && ' '}${t}`;
  }
  return out.filter(x => x.text && (x.options.length >= 2 || x.text.includes('?'))).map(q => {
    const letter = q.note.match(/(?:answer|correct|key)[^:]{0,30}:\s*\(?([a-e])\b/i)?.[1].toLowerCase();
    const correct = letter ? letter.charCodeAt(0) - 97 : undefined;
    return {
      ...q, correct,
      answerFromSource: !!q.note && !/student|not official|unofficial|no official/i.test(q.note) && correct !== undefined,
      uncertain: /uncertain|not sure/i.test(q.note),
    };
  });
}

// a textbook: read to fill gaps, never taught as its own lecture
export const isReference = name => /(^|[\s_.-])((text)?book|reference)([\s_.-]|$)/i.test(name) && !isExam(name); // "open-book exam" is an exam

export const pageLabel = (fileId, page) => `[${fileId.slice(1)}:${page}]`;

/** files: [{id, name, pages}] lecture files; ranges (optional) limits the pages. */
export function pagesText(files, ranges) {
  const wanted = (f, p) => !ranges || ranges.some(r => r.file === f.id && p.page >= r.from && p.page <= r.to);
  return files.map(f => {
    const pages = f.pages.filter(p => wanted(f, p) && !p.duplicate && p.text);
    return pages.length ? `FILE ${f.id.slice(1)}: ${f.name}\n` + pages.map(p => `${pageLabel(f.id, p.page)} ${p.text}`).join('\n') : '';
  }).filter(Boolean).join('\n');
}

/** Pictures of the pages, several to a sheet. */
// shortcut: 50 sheets (200 pages) a call, the rest is text only; split the call if bigger files turn up
export function sheetsOf(files, ranges, cap = 50) {
  const found = new Map(); // path -> file
  for (const f of files) for (const p of f.pages) {
    if (ranges && !ranges.some(r => r.file === f.id && p.page >= r.from && p.page <= r.to)) continue;
    // sessions made before every page was pictured have one p.sheet
    for (const path of p.sheets ?? (p.sheet ? [p.sheet] : [])) found.set(path, f);
  }
  return [...found].slice(0, cap).map(([path, f]) => ({ path, label: `Pictures of pages from file ${f.id.slice(1)} (${f.name}):` }));
}

export const questionsText = questions => Object.entries(questions).map(([alias, q]) =>
  `${alias} (${q.source}) ${q.text}` + (q.options ?? []).map((o, i) => ` ${'abcde'[i]}) ${o}`).join('') +
  (q.note ? ` | note: ${q.note.slice(0, 160)}` : '') + (q.uncertain ? ' [uncertain]' : '')).join('\n');
