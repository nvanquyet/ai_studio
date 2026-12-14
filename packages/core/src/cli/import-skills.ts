import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { loadConfig, loadYaml } from '../loader.js';
import { applyAccepted, curationSchema, treeDigestInput, validateCuration } from '../skills/curation.js';
import { scanText, vetVerdict, type ScanFinding } from '../skills/scan.js';

// Usage: tsx src/cli/import-skills.ts [--dry-run] [--only <department>]
// Copies each curated skill (with its LICENSE) into ai-studio/skills/<department>/<skill>/, scanning every text file first.
// A skill with a critical/high finding is NOT copied. The lock file is deterministic (no timestamps) so a re-run changes nothing.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const personal = path.resolve(aiStudio, '..');
const { studio } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const cur = loadYaml(path.join(aiStudio, 'config', 'skills.yaml'), curationSchema);

const problems = validateCuration(cur, studio);
if (problems.length) { for (const p of problems) console.error(`INVALID ${p.path}: ${p.message}`); process.exit(1); }

const lock = parse(readFileSync(path.join(aiStudio, 'vendor.lock.yaml'), 'utf8').replace(/^﻿/, '')) as { sources: { name: string; commit: string; license: string; url: string }[] };
const lockByName = new Map(lock.sources.map((s) => [s.name, s]));

const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.github', '.venv']);
const MAX_FILE = 1_500_000;
const TEXT_EXT = /\.(md|txt|py|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd|json|yaml|yml|toml|cfg|ini|rb|lua|cs|html|css)$/i;

interface FileInfo { rel: string; abs: string; sha256: string; size: number }
function walk(root: string, rel = ''): { files: FileInfo[]; skipped: string[] } {
  const files: FileInfo[] = []; const skipped: string[] = [];
  for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      const sub = walk(root, r); files.push(...sub.files); skipped.push(...sub.skipped);
    } else if (e.isFile()) {
      const abs = path.join(root, r); const size = statSync(abs).size;
      if (size > MAX_FILE) { skipped.push(`${r} (${Math.round(size / 1024)} KB)`); continue; }
      files.push({ rel: r, abs, size, sha256: createHash('sha256').update(readFileSync(abs)).digest('hex') });
    }
  }
  return { files, skipped };
}

interface LockEntry { department: string; skill: string; source: string; commit: string | null; license: string; files: number; digest: string; scan: string; findings: number; acceptedFindings?: number; copied: boolean; skippedFiles?: string[] }
const entries: LockEntry[] = [];
const blocked: { id: string; findings: ScanFinding[] }[] = [];
const review: { id: string; findings: ScanFinding[] }[] = [];
const missing: string[] = [];
const only = val('only');

for (const [dept, list] of Object.entries(cur.departments).sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (only && dept !== only) continue;
  for (const s of [...list].sort((a, b) => (a.skill < b.skill ? -1 : 1))) {
    const src = cur.sources[s.source]!;
    const srcDir = path.join(personal, src.dir, s.path ?? s.skill);
    const id = `${dept}/${s.skill}`;
    if (!existsSync(path.join(srcDir, 'SKILL.md'))) { missing.push(`${id}: no SKILL.md at ${path.relative(personal, srcDir)}`); continue; }

    const { files, skipped } = walk(srcDir);
    const findings: ScanFinding[] = [];
    for (const f of files) if (TEXT_EXT.test(f.rel)) findings.push(...scanText(f.rel, readFileSync(f.abs, 'utf8')));
    const { kept, dropped } = applyAccepted(id, findings, cur.accepted);
    findings.splice(0, findings.length, ...kept);
    const verdict = vetVerdict(findings);
    const lockSrc = src.lockName ? lockByName.get(src.lockName) : undefined;
    if (src.lockName && !lockSrc) { missing.push(`${id}: vendor.lock.yaml has no source "${src.lockName}"`); continue; }
    const license = lockSrc?.license || src.license || '';
    if (!license) { missing.push(`${id}: no license recorded for source ${s.source} (review it, then fix vendor.lock.yaml)`); continue; }
    if (!files.some((f) => /^licen[sc]e/i.test(f.rel)) && !existsSync(path.join(personal, src.dir, 'LICENSE')) && src.lockName) {
      // single-repo sources keep LICENSE at the repo root, one level above skills/
    }

    const copy = verdict.verdict !== 'block';
    if (verdict.verdict === 'block') blocked.push({ id, findings: findings.filter((f) => f.severity === 'critical' || f.severity === 'high') });
    if (verdict.verdict === 'review') review.push({ id, findings: findings.filter((f) => f.severity === 'medium') });

    if (copy && !flag('dry-run')) {
      const target = path.join(aiStudio, 'skills', dept, s.skill);
      rmSync(target, { recursive: true, force: true });
      mkdirSync(target, { recursive: true });
      for (const f of files) { const t = path.join(target, f.rel); mkdirSync(path.dirname(t), { recursive: true }); cpSync(f.abs, t); }
      // keep the upstream licence next to the skill so redistribution stays compliant
      const lic = [path.join(srcDir, 'LICENSE'), path.join(personal, src.dir, '..', 'LICENSE'), path.join(personal, src.dir, 'LICENSE')].find((p) => existsSync(p));
      if (lic && !files.some((f) => f.rel === 'LICENSE')) cpSync(lic, path.join(target, 'LICENSE.upstream'));
    }
    entries.push({
      department: dept, skill: s.skill, source: s.source, commit: lockSrc?.commit ?? null, license,
      files: files.length, digest: createHash('sha256').update(treeDigestInput(files)).digest('hex'),
      scan: verdict.max, findings: findings.length, ...(dropped.length ? { acceptedFindings: dropped.length } : {}), copied: copy, ...(skipped.length ? { skippedFiles: skipped } : {}),
    });
  }
}

if (!flag('dry-run') && !only) {
  mkdirSync(path.join(aiStudio, 'skills'), { recursive: true });
  writeFileSync(path.join(aiStudio, 'skills', 'SKILLS-LOCK.yaml'), '# Generated by import-skills. Do not edit. Pins every skill by upstream commit and content digest.\n' + stringify({ version: 1, skills: entries }, { lineWidth: 0 }));
}

const copied = entries.filter((e) => e.copied).length;
console.log(`${flag('dry-run') ? 'DRY RUN ' : ''}skills: ${copied} copied, ${blocked.length} blocked, ${review.length} need review, ${missing.length} missing`);
for (const m of missing) console.log('  MISSING ' + m);
for (const b of blocked) { console.log(`  BLOCKED ${b.id}`); for (const f of b.findings.slice(0, 3)) console.log(`     ${f.severity} ${f.rule} ${f.file}:${f.line}  ${f.excerpt.slice(0, 90)}`); }
for (const r of review) console.log(`  REVIEW  ${r.id}: ${r.findings.length} medium finding(s) (${[...new Set(r.findings.map((f) => f.rule))].join(', ')})`);
process.exit(missing.length > 0 || blocked.length > 0 ? 1 : 0);
