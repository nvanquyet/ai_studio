import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PaperclipClient } from '../paperclip/client.js';
import { auditFile, auditStatus, exportAudit } from '../ops/jobs.js';
import { studioDataFor } from '../ops/studioData.js';

// Usage: tsx src/cli/audit-export.ts [--company "AI Game Studio"] [--verify]
// Appends new Paperclip activity-log events to ai-studio/data/audit/<company>.ndjson as a hash chain (each line commits to the previous one),
// so later edits or deletions of exported history are detectable. --verify only checks the existing file. The console's Ops tab does the same.
const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const { vars } = studioDataFor(path.resolve(here, '../../../../config'));
const company = val('company') ?? 'AI Game Studio';
const file = auditFile(vars.DATA, company);

if (args.includes('--verify')) {
  const s = auditStatus(file);
  console.log(s.verdict.ok ? `audit chain OK: ${s.entries} entries (${file})` : `audit chain BROKEN at entry ${s.verdict.brokenAt}: ${s.verdict.reason}`);
  process.exit(s.verdict.ok ? 0 : 1);
}
try {
  const r = await exportAudit(new PaperclipClient(val('base')), company, file);
  console.log(r.added === 0 ? `audit up to date: ${r.total} entries` : `audit: +${r.added} entries (total ${r.total}) -> ${file}`);
} catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); }
