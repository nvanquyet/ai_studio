import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadConfig } from '../loader.js';
import { PaperclipClient, asList } from '../paperclip/client.js';

// Usage: tsx src/cli/publish-skills.ts [--company "AI Game Studio"] [--only <skill>] [--dry-run]
// Publishes the imported skills (ai-studio/skills, pinned by SKILLS-LOCK.yaml) into Paperclip through its API and assigns each department's
// skills to that department's agents with mode "add", so Paperclip's own bundled skills stay on every agent.
// A skill is re-uploaded only when its digest changed (the short digest is kept in the skill tagline).
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const { studio } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const lock = parse(readFileSync(path.join(aiStudio, 'skills', 'SKILLS-LOCK.yaml'), 'utf8')) as { skills: { department: string; skill: string; digest: string; copied: boolean }[] };

const api = new PaperclipClient(val('base'));
const companyName = val('company') ?? studio.company.name;
const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === companyName);
if (!company) { console.error(`company "${companyName}" not found`); process.exit(2); }

type RawSkill = { id: string; key: string; slug: string; tagline?: string | null };
const existing = new Map(asList<RawSkill>(await api.request('GET', `/companies/${company.id}/skills`), 'skills').map((s) => [s.slug, s]));

const walk = (root: string, rel = ''): string[] => readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((e) => {
  const r = rel ? `${rel}/${e.name}` : e.name;
  return e.isDirectory() ? walk(root, r) : [r];
});
const TEXT = /\.(md|txt|py|js|mjs|ts|sh|ps1|json|ya?ml|toml|cfg|csv|html|css|lua|cs|rb)$/i;

// unique skills: the same skill given to several departments is published once
const unique = new Map<string, { digest: string; dir: string }>();
for (const s of lock.skills.filter((x) => x.copied)) {
  const prev = unique.get(s.skill);
  if (prev && prev.digest !== s.digest) { console.error(`skill "${s.skill}" has different content in two departments; rename one in config/skills.yaml`); process.exit(1); }
  if (!prev) unique.set(s.skill, { digest: s.digest, dir: path.join(aiStudio, 'skills', s.department, s.skill) });
}

const keyBySlug = new Map<string, string>();
let created = 0, updated = 0, unchanged = 0, filesSent = 0;
for (const [slug, { digest, dir }] of [...unique].sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (val('only') && val('only') !== slug) continue;
  const tag = `sha256:${digest.slice(0, 12)}`;
  const have = existing.get(slug);
  if (have && have.tagline === tag) { keyBySlug.set(slug, have.key); unchanged++; continue; }
  if (flag('dry-run')) { console.log(`${have ? 'update' : 'create'} ${slug}`); continue; }

  const md = readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const description = (/^description:\s*"?(.+?)"?\s*$/m.exec(md)?.[1] ?? slug).slice(0, 400);
  let skill: RawSkill;
  if (have) { skill = have; updated++; }
  else { skill = await api.request<RawSkill>('POST', `/companies/${company.id}/skills`, { name: slug, slug, description, markdown: md, tagline: tag }); created++; }
  for (const rel of walk(dir)) {
    if (rel === 'SKILL.md' && !have) continue; // sent with create
    const abs = path.join(dir, rel);
    if (statSync(abs).size > 1_500_000) continue;
    const isText = TEXT.test(rel);
    await api.request('PATCH', `/companies/${company.id}/skills/${skill.id}/files`, {
      path: rel, content: isText ? readFileSync(abs, 'utf8') : readFileSync(abs).toString('base64'), encoding: isText ? 'utf8' : 'base64',
    });
    filesSent++;
  }
  if (have) await api.request('PATCH', `/companies/${company.id}/skills/${skill.id}`, { tagline: tag }).catch(() => undefined);
  keyBySlug.set(slug, skill.key);
}
console.log(`skills: ${created} created, ${updated} updated, ${unchanged} unchanged, ${filesSent} files uploaded`);
if (flag('dry-run') || val('only')) process.exit(0);

// assign to agents
type RawAgent = { id: string; name: string; metadata?: { studio?: { department?: string } } };
const agents = asList<RawAgent>(await api.request('GET', `/companies/${company.id}/agents`), 'agents');
const wantedByDept = new Map<string, string[]>();
for (const s of lock.skills.filter((x) => x.copied)) {
  const key = keyBySlug.get(s.skill) ?? existing.get(s.skill)?.key;
  if (key) wantedByDept.set(s.department, [...(wantedByDept.get(s.department) ?? []), key]);
}
let assigned = 0;
for (const a of agents) {
  const dept = a.metadata?.studio?.department; const keys = dept ? wantedByDept.get(dept) : undefined;
  if (!keys?.length) continue;
  try { await api.request('POST', `/agents/${a.id}/skills/sync`, { mode: 'add', desiredSkills: keys }); assigned++; }
  catch (e) { console.error(`  could not assign skills to ${a.name}: ${(e as Error).message.slice(0, 200)}`); }
}
console.log(`assigned skills to ${assigned} of ${agents.length} agents`);
