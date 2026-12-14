import { z } from 'zod';
import type { StudioConfig } from '../config.js';

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/, 'kebab-case, 2-64 chars');

/** config/skills.yaml: which community skill each department gets. */
export const curationSchema = z.object({
  version: z.literal(1),
  /** source id -> where its skill folders live, relative to the Personal workspace root, and its name in vendor.lock.yaml */
  sources: z.record(
    idSchema,
    z.object({
      dir: z.string().min(1),
      /** `name` of the entry in vendor.lock.yaml. Absent for our own skills. */
      lockName: z.string().optional(),
      /** SPDX id, only needed when there is no vendor.lock entry (own skills). */
      license: z.string().optional(),
    }),
  ),
  /**
   * Reviewed false positives of the vetting scanner. Each entry silences ONE rule in ONE file of ONE skill and must say why.
   * Adding one is part of the same L2 `new-skill` decision as adding the skill.
   */
  accepted: z
    .array(z.object({ skill: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+$/, 'department/skill'), rule: z.string().min(1), file: z.string().min(1), reason: z.string().min(10) }))
    .default([]),
  /** department id -> skills */
  departments: z.record(
    idSchema,
    z.array(
      z.object({
        skill: idSchema,
        source: idSchema,
        /** folder name inside the source dir when it differs from `skill` */
        path: z.string().optional(),
        why: z.string().min(1),
      }),
    ),
  ),
});
export type Curation = z.infer<typeof curationSchema>;

export interface CurationIssue { path: string; message: string }

/** Cross-checks that zod cannot express. Returns every problem instead of stopping at the first. */
export function validateCuration(cur: Curation, studio: StudioConfig): CurationIssue[] {
  const issues: CurationIssue[] = [];
  const depts = new Map(studio.departments.map((d) => [d.id, d]));
  for (const [dept, list] of Object.entries(cur.departments)) {
    const d = depts.get(dept);
    if (!d) { issues.push({ path: `departments.${dept}`, message: 'unknown department' }); continue; }
    const seen = new Set<string>();
    for (const [i, s] of list.entries()) {
      if (seen.has(s.skill)) issues.push({ path: `departments.${dept}[${i}]`, message: `duplicate skill "${s.skill}"` });
      seen.add(s.skill);
      if (!cur.sources[s.source]) issues.push({ path: `departments.${dept}[${i}]`, message: `unknown source "${s.source}"` });
    }
    const missing = d.skills.filter((n) => !seen.has(n));
    if (missing.length) issues.push({ path: `departments.${dept}`, message: `studio.yaml lists skills not curated here: ${missing.join(', ')}` });
    const extra = [...seen].filter((n) => !d.skills.includes(n));
    if (extra.length) issues.push({ path: `departments.${dept}`, message: `curated skills missing from studio.yaml: ${extra.join(', ')}` });
  }
  for (const d of studio.departments) {
    if (d.skills.length > 0 && !cur.departments[d.id]) issues.push({ path: `departments.${d.id}`, message: 'department has skills in studio.yaml but no curation entry' });
  }
  for (const [id, s] of Object.entries(cur.sources)) {
    if (!s.lockName && !s.license) issues.push({ path: `sources.${id}`, message: 'needs lockName (third party) or license (own)' });
  }
  return issues;
}

/** Stable text hash input for a skill folder: sorted `relative path NUL sha256` lines. The CLI supplies the per-file hashes. */
export function treeDigestInput(files: readonly { rel: string; sha256: string }[]): string {
  return [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)).map((f) => `${f.rel}\0${f.sha256}`).join('\n');
}

export type AcceptedFinding = Curation['accepted'][number];

/** Drop findings the CTO already reviewed. Pure. `skillId` is `department/skill`. Exact rule + file match only. */
export function applyAccepted<T extends { rule: string; file: string }>(skillId: string, findings: readonly T[], accepted: readonly AcceptedFinding[]): { kept: T[]; dropped: T[] } {
  const kept: T[] = []; const dropped: T[] = [];
  for (const f of findings) (accepted.some((a) => a.skill === skillId && a.rule === f.rule && a.file === f.file) ? dropped : kept).push(f);
  return { kept, dropped };
}
