import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { scanText } from '../skills/scan.js';

// Usage: tsx src/cli/validate-agents.ts
// Every role in studio.yaml must have agents/<department>/<prompt or role-id>.md with matching front matter and the required sections,
// and no prompt may trip the dangerous-pattern scanner. Prints every problem; exit 1 if any.
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const { studio } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const SECTIONS = ['## Mission', '## You own', '## You do not own', '## How you work', '## Quality bar', '## Escalate to the CTO', '## Hard rules'];
const problems: string[] = []; let n = 0;
for (const d of studio.departments) for (const r of d.roles) {
  const rel = `agents/${d.id}/${r.prompt ?? r.id + '.md'}`;
  const file = path.join(aiStudio, rel);
  if (!existsSync(file)) { problems.push(`${rel}: missing`); continue; }
  n++;
  const text = readFileSync(file, 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  if (!new RegExp(`^name:\\s*${r.id}\\s*$`, 'm').test(fm)) problems.push(`${rel}: front matter name must be "${r.id}"`);
  if (!new RegExp(`^department:\\s*${d.id}\\s*$`, 'm').test(fm)) problems.push(`${rel}: front matter department must be "${d.id}"`);
  for (const s of SECTIONS) if (!text.includes(s)) problems.push(`${rel}: missing section "${s}"`);
  for (const w of d.reviewers) {
    const rd = studio.departments.find((x) => x.id === w);
    const names = [w, w.replace(/-/g, ' '), rd?.name ?? ''].filter(Boolean).map((x) => x.toLowerCase());
    if (!names.some((nm) => text.toLowerCase().includes(nm))) problems.push(`${rel}: does not mention reviewer department "${rd?.name ?? w}"`);
  }
  for (const f of scanText(rel, text)) if (f.severity !== 'low') problems.push(`${rel}:${f.line}: scanner ${f.severity} ${f.rule}`);
}
// stray prompt files with no role
for (const d of studio.departments) {
  const dir = path.join(aiStudio, 'agents', d.id);
  if (!existsSync(dir)) continue;
  const expected = new Set(d.roles.map((r) => r.prompt ?? r.id + '.md'));
  for (const f of readdirSync(dir)) if (!expected.has(f)) problems.push(`agents/${d.id}/${f}: no role refers to this file`);
}
console.log(problems.length ? problems.join('\n') : `agents OK: ${n} role prompts`);
process.exit(problems.length ? 1 : 0);
