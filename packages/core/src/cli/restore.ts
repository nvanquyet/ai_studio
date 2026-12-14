import path from 'node:path';
import { restoreBundle, verifyBundle } from '../ops/bundle.js';

// Usage: STUDIO_BACKUP_PASSPHRASE=... tsx src/cli/restore.ts --from <bundle dir> [--to <new empty dir>]
// Without --to it only verifies (the restore test). With --to it writes the decrypted files there; it refuses a non-empty directory.
// Putting master.key back into the Paperclip instance is a deliberate manual step described in docs/runbooks/restore.md.
const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const pass = process.env.STUDIO_BACKUP_PASSPHRASE;
const from = val('from');
if (!pass || !from) { console.error('usage: set STUDIO_BACKUP_PASSPHRASE; --from <bundle dir> [--to <dir>]'); process.exit(2); }
const to = val('to');
try {
  if (!to) {
    const r = verifyBundle(path.resolve(from), pass);
    console.log(r.ok ? `verify ok: ${r.manifest!.files.length} files from ${r.manifest!.createdAt}` : 'verify FAILED\n  ' + r.problems.join('\n  '));
    process.exit(r.ok ? 0 : 1);
  }
  const files = restoreBundle(path.resolve(from), pass, path.resolve(to));
  console.log(`restored ${files.length} files into ${path.resolve(to)}`);
} catch (e) { console.error((e as Error).message); process.exit(1); }
