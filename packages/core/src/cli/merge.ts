import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { PaperclipClient } from '../paperclip/client.js';
import { runGate } from '../gate/runGate.js';
import { studioDataFor } from '../ops/studioData.js';

// Usage: tsx src/cli/merge.ts --project demo --issue AIG-1 [--apply] [--security none|low|medium|high|critical]
// The autonomous CTO Agent handles L2 in the project copy.
// Exit codes: 0 merged / merge allowed, 3 waiting for CTO, 4 blocked, 2 usage error.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

const here = path.dirname(fileURLToPath(import.meta.url));
const { rules, projects } = loadConfig(path.resolve(here, '../../../../config'), (d) => readdirSync(d));
const project = projects.find((p) => p.id === val('project'));
const issueRef = val('issue');
if (!project || !issueRef) { console.error('usage: --project <id> --issue <AIG-1|uuid> [--apply]'); process.exit(2); }

const r = await runGate(new PaperclipClient(val('base')), rules, project, issueRef, { apply: flag('apply'), report: { dataDir: studioDataFor(path.resolve(here, '../../../../config')).vars.DATA, actor: 'Operator (merge CLI)' }, security: val('security') as 'none' | 'low' | 'medium' | 'high' | 'critical' | undefined });
console.log(`${r.issue.identifier}: ${r.issue.title}`);
if (r.stopped) { console.log(r.stopped); process.exit(r.state === null ? 2 : 4); }
const d = r.decision!;
console.log(`changed: ${r.paths.join(', ') || '(none)'}`);
console.log(`qa: ${r.qa}; cross-review: ${r.state!.crossReview}; level: ${d.level}${d.reasons.length ? ' (' + d.reasons.join('; ') + ')' : ''}`);
if (r.cardNote) console.log(r.cardNote);
console.log(`verdict: ${d.action}${d.blockers.length ? ' - ' + d.blockers.join('; ') : ''}`);
for (const f of r.secrets.slice(0, 10)) console.log(`  SECRET ${f.rule} ${f.file}:${f.line}  ${f.redacted}`);
if (r.qaTail) console.log(r.qaTail);
if (d.action === 'wait_cto') process.exit(3);
if (d.action === 'blocked') process.exit(4);
if (r.merged) console.log(`merged ${r.merged.branch} into ${r.merged.base} at ${r.merged.sha.slice(0, 10)}`);
else if (!flag('apply')) console.log('dry run: pass --apply to commit and merge');
