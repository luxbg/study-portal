import test from 'node:test';
import assert from 'node:assert/strict';
import { pronounce } from '../lib/tts.mjs';

test('letters are said as letters, words stay words', () => {
  for (const [written, said] of [
    ['A covers zero. B then A: BA is new.', 'eh covers zero. B then eh: B eh is new.'],
    ['W is AB, K is A. ABA is new.', 'W is eh B, K is eh. eh B eh is new.'],
    ['The text is BABAABAAA.', 'The text is B, eh, B, eh, eh, B, eh, eh, eh.'],
    ['A file is just a lot of bits. A gives zero.', 'A file is just a lot of bits. eh gives zero.'],
    ['Next, MEET ME. JAD and ASCII, true OR false.', 'Next, MEET ME. JAD and ASCII, true OR false.'],
    ['Our ROI: A question.', 'Our R O I: A question.'],
  ]) assert.equal(pronounce(written), said);
});
