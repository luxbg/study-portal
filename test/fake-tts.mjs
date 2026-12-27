#!/usr/bin/env node
import fs from 'node:fs';
import { createInterface } from 'node:readline';

console.log('{"ready":true}');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, out } = JSON.parse(line);
  fs.writeFileSync(out, 'ID3 fake mp3 0123456789');
  console.log(JSON.stringify({ id, ok: true, duration: 1.5, error: null }));
});
