import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type ChangeArea = 'accounts' | 'config' | 'task' | 'gate' | 'merge' | 'approval' | 'routine' | 'agent' | 'ops' | 'security' | 'project';
export type DesignStatus = 'matches' | 'deviates' | 'n/a';

/** One thing that happened to a project: who did what, the before/after, and how it stands against the design (the approved configuration). */
export interface ChangeEntry {
  at: Date;
  area: ChangeArea;
  /** "CTO (console)", "CTO (CLI)", "agent: Product & Design / Creative Director", "scheduled routine"... */
  actor: string;
  action: string;
  details?: readonly string[];
  design?: { status: DesignStatus; note: string };
}

export const COMPANY_REPORT = '_company';
/** `dataDir` is the studio's data folder (${DATA}): reports live in ${DATA}\reports\<project>\CHANGES.md. */
export const reportPath = (dataDir: string, project: string) => path.join(dataDir, 'reports', project, 'CHANGES.md');

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const ONE_LINE = (s: string) => s.replace(/[\r\n]+/g, ' ').slice(0, 400);

/** Markdown for one entry. Pure. Never includes secret values: callers pass names and locations only. */
export function renderEntry(e: ChangeEntry): string {
  const lines = [`## ${stamp(e.at)} - ${e.area}: ${ONE_LINE(e.action)}`, `- Who: ${ONE_LINE(e.actor)}`];
  for (const d of e.details ?? []) lines.push(`- ${ONE_LINE(d)}`);
  if (e.design) lines.push(`- Versus design: ${e.design.status === 'matches' ? 'matches the design' : e.design.status === 'deviates' ? 'DEVIATES from the design' : 'not a design item'}${e.design.note ? ` - ${ONE_LINE(e.design.note)}` : ''}`);
  return lines.join('\n') + '\n';
}

/**
 * Append an entry to the project's report file (created with a header when new). Returns the file path.
 * An entry identical to the last one (same minute, same text: a double click or a retried request) is not written twice.
 */
export function recordChange(dataDir: string, project: string | null, e: ChangeEntry): string {
  const file = reportPath(dataDir, project ?? COMPANY_REPORT);
  mkdirSync(path.dirname(file), { recursive: true });
  if (!existsSync(file)) writeFileSync(file, `# Change report - ${project ?? 'company-wide'}\n\nEvery action and configuration change, newest at the bottom, written by AI Studio.\n"Versus design" compares with the approved configuration and design documents.\n\n`);
  const entry = renderEntry(e) + '\n';
  if (readFileSync(file, 'utf8').endsWith(entry)) return file;
  appendFileSync(file, entry);
  return file;
}

export function readReport(dataDir: string, project: string, maxChars = 200_000): { path: string; text: string; truncated: boolean } {
  const file = reportPath(dataDir, project);
  if (!existsSync(file)) return { path: file, text: '', truncated: false };
  const t = readFileSync(file, 'utf8');
  return { path: file, text: t.length > maxChars ? t.slice(t.length - maxChars) : t, truncated: t.length > maxChars };
}

/** Flatten a parsed YAML/JSON value to `a.b.c -> scalar` for diffing. */
export function flatten(v: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (x: unknown, p: string) => {
    if (x && typeof x === 'object' && !Array.isArray(x)) { const o = x as Record<string, unknown>; if (Object.keys(o).length === 0 && p) out.set(p, '{}'); for (const k of Object.keys(o)) walk(o[k], p ? `${p}.${k}` : k); }
    else out.set(p, Array.isArray(x) ? JSON.stringify(x) : String(x));
  };
  walk(v, prefix);
  return out;
}

/** Human lines for what changed between two parsed documents ("accounts.claude: local-claude -> claude-a1", "+ added", "- removed"). Pure. */
export function diffLines(before: unknown, after: unknown, limit = 30): string[] {
  const a = flatten(before), b = flatten(after); const out: string[] = [];
  for (const [k, v] of b) { if (!a.has(k)) out.push(`added ${k} = ${v}`); else if (a.get(k) !== v) out.push(`${k}: ${a.get(k)} -> ${v}`); }
  for (const k of a.keys()) if (!b.has(k)) out.push(`removed ${k}`);
  return out.length > limit ? [...out.slice(0, limit), `... and ${out.length - limit} more`] : out;
}
