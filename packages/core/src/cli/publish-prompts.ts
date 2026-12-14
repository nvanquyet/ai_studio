import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { PaperclipClient, asList } from '../paperclip/client.js';

// Usage: tsx src/cli/publish-prompts.ts [--company "AI Game Studio"] [--dry-run]
// Writes agents/<department>/<role>.md (front matter removed) into each Paperclip agent's managed AGENTS.md. Idempotent: unchanged text is not rewritten.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const { studio } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const api = new PaperclipClient(val('base'));
const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === (val('company') ?? studio.company.name));
if (!company) { console.error('company not found'); process.exit(2); }

type RawAgent = { id: string; name: string; metadata?: { studio?: { department?: string; role?: string } } };
const agents = asList<RawAgent>(await api.request('GET', `/companies/${company.id}/agents`), 'agents');
let written = 0, same = 0, missing = 0;
for (const a of agents) {
  const m = a.metadata?.studio; if (!m?.department || !m.role) continue;
  const role = studio.departments.find((d) => d.id === m.department)?.roles.find((r) => r.id === m.role);
  const file = path.join(aiStudio, 'agents', m.department, role?.prompt ?? `${m.role}.md`);
  if (!existsSync(file)) { console.log(`missing prompt for ${a.name}: ${file}`); missing++; continue; }
  const body = readFileSync(file, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim() + '\n';
  const cur = await api.request<{ content?: string; revision?: { id?: string } }>('GET', `/agents/${a.id}/instructions-bundle/file?path=AGENTS.md`).catch(() => ({ content: undefined, revision: undefined }));
  if (cur.content === body) { same++; continue; }
  if (!flag('dry-run')) await api.request('PUT', `/agents/${a.id}/instructions-bundle/file`, { path: 'AGENTS.md', content: body, baseRevisionId: cur.revision?.id ?? null });
  written++;
}
console.log(`${flag('dry-run') ? 'DRY RUN ' : ''}prompts: ${written} written, ${same} unchanged, ${missing} missing prompt files`);
process.exit(missing ? 1 : 0);
