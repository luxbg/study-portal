import test from 'node:test';
import assert from 'node:assert/strict';
import { isReference, sheetsOf } from '../lib/material.mjs';

test('every page picture is sent once; ranges pick their own; old sessions still work', () => {
  const page = (n, ...sheets) => ({ page: n, sheets });
  const files = [
    { id: 'f1', name: 'a.pdf', pages: [page(1, 's1'), page(2, 's1'), page(5, 's2', 's3'), { page: 6 }] },
    { id: 'f2', name: 'old.pdf', pages: [{ page: 1, sheet: 'o1' }] },
  ];
  const paths = (...a) => sheetsOf(files, ...a).map(x => x.path);
  assert.deepEqual(paths(), ['s1', 's2', 's3', 'o1']);
  assert.deepEqual(paths([{ file: 'f1', from: 4, to: 5 }]), ['s2', 's3']);
  assert.deepEqual(paths([]), []);
});

test('textbook files are references, lectures are not', () => {
  for (const n of ['Multimedia Book.pdf', 'Book reference L3.pdf', 'textbook_ch2.pdf']) assert.ok(isReference(n), n);
  for (const n of ['Lecture 01.pdf', 'Facebook case.pdf', 'Bookkeeping.pdf', 'Consumer Preferences.pdf', 'Open-book exam.pdf']) assert.ok(!isReference(n), n);
});
