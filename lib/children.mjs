import { spawn } from 'node:child_process';
import os from 'node:os';

// an Intel node under Rosetta would start the universal Python as Intel, which cannot load the arm64 packages
const rosetta = process.platform === 'darwin' && process.arch === 'x64' && os.cpus()[0]?.model.startsWith('Apple');

const children = new Set();
export function start(cmd, args, opts) {
  if (rosetta && cmd.includes('/.venv/')) [cmd, args] = ['/usr/bin/arch', ['-arm64', cmd, ...args]];
  const child = spawn(cmd, args, opts);
  children.add(child);
  child.on('close', () => children.delete(child));
  child.on('error', () => children.delete(child));
  return child;
}
export const killAll = () => { for (const c of children) c.kill('SIGKILL'); };
process.on('exit', killAll);
