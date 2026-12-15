import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBackup } from '../ops/jobs.js';
import { studioDataFor } from '../ops/studioData.js';

// Usage: STUDIO_BACKUP_PASSPHRASE=... tsx src/cli/backup.ts [--keep 14] [--out <dir>]
// Encrypts the Paperclip master key, signing key, config and the newest database dump into ai-studio/data/backups/<timestamp>/,
// then decrypts everything in memory to prove the bundle restores. The passphrase is read from the environment only (never a CLI argument,
// which would leak into shell history and process lists) and is never written anywhere. The console's Ops tab runs the same job.
const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const { dirs } = studioDataFor(path.resolve(here, '../../../../config'));
const home = process.env.PAPERCLIP_INSTANCE_DIR ?? path.join(os.homedir(), '.paperclip', 'instances', 'default');
const pass = process.env.STUDIO_BACKUP_PASSPHRASE;
if (!pass) { console.error('set STUDIO_BACKUP_PASSPHRASE (12+ characters) in the environment'); process.exit(2); }
try {
  const r = runBackup(home, path.resolve(val('out') ?? dirs.backups), pass, Number(val('keep') ?? 14));
  console.log(`backup ok: ${r.dir}`);
  for (const f of r.files) console.log(`  ${f.name}  ${f.bytes} bytes`);
  console.log(`verified by decrypting every file; pruned ${r.pruned} old bundle(s)`);
} catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); }
