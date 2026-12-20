// Standalone project copy. The template itself is never an execution target.
import path from 'node:path';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
const dir = path.resolve(import.meta.dirname, '..');
if (!existsSync(path.join(dir, 'engine.json')) || path.basename(path.dirname(dir)) !== '_flows') {
  throw Error('Start from the Client workspace. Only a project flow copy can run.');
}
const lock = path.join(dir, 'runner.pid');
if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, 'utf8'));
  try { process.kill(pid, 0); process.exit(0); }
  catch (err) { if (err.code !== 'ESRCH') throw err; unlinkSync(lock); }
}
writeFileSync(lock, String(process.pid), { flag: 'wx' });
try {
  const { tick } = await import('../packages/core/src/agency/engine.js');
  const { control, stateOf } = await import('../packages/core/src/agency/state.js');
  while (control(dir, path.basename(dir)).running) {
    await tick(dir);
    if (process.argv.includes('--once') || stateOf(dir).finished) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
} finally {
  if (Number(readFileSync(lock, 'utf8')) === process.pid) unlinkSync(lock);
}
