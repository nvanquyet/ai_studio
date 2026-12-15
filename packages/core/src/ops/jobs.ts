import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { asList, type PaperclipApi } from '../paperclip/client.js';
import { extendChain, verifyChain, type ChainEntry, type ChainVerdict } from '../security/hashChain.js';
import { createBundle, pruneBundles, verifyBundle, MANIFEST, type BundleSource, type Manifest } from './bundle.js';

/** Encrypted backup of the Paperclip instance secrets/config/db dump into outRoot/<timestamp>/, verified by decrypting every file. */
export function runBackup(instanceDir: string, outRoot: string, passphrase: string, keep = 14): { dir: string; files: { name: string; bytes: number }[]; pruned: number } {
  const sources: BundleSource[] = [];
  const add = (name: string, p: string) => { if (existsSync(p)) sources.push({ name, path: p }); };
  add('master.key', path.join(instanceDir, 'secrets', 'master.key'));
  add('decision-signing.key', path.join(instanceDir, 'secrets', 'decision-signing.key'));
  add('config.json', path.join(instanceDir, 'config.json'));
  const dumps = path.join(instanceDir, 'data', 'backups');
  if (existsSync(dumps)) {
    const newest = readdirSync(dumps).filter((f) => f.endsWith('.sql.gz')).map((f) => ({ f, t: statSync(path.join(dumps, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
    if (newest) add('db.sql.gz', path.join(dumps, newest.f));
  }
  if (!sources.some((s) => s.name === 'master.key')) throw new Error('master.key not found: nothing worth backing up');
  const { dir, manifest } = createBundle(sources, outRoot, passphrase, new Date(), 'paperclip instance backup');
  const check = verifyBundle(dir, passphrase);
  if (!check.ok) throw new Error('backup written but FAILED verification: ' + check.problems.join('; '));
  return { dir, files: manifest.files.map((f) => ({ name: f.name, bytes: f.bytes })), pruned: pruneBundles(outRoot, keep).length };
}

export interface BackupInfo { name: string; createdAt: string; ageHours: number; files: string[]; bytes: number }
/** Bundles under outRoot (newest first), read from their plain manifests; no passphrase needed. */
export function listBackups(outRoot: string, now = new Date()): BackupInfo[] {
  if (!existsSync(outRoot)) return [];
  const out: BackupInfo[] = [];
  for (const d of readdirSync(outRoot)) {
    const mf = path.join(outRoot, d, MANIFEST);
    if (!existsSync(mf)) continue;
    try {
      const m = JSON.parse(readFileSync(mf, 'utf8')) as Manifest;
      out.push({ name: d, createdAt: m.createdAt, ageHours: (now.getTime() - Date.parse(m.createdAt)) / 3_600_000, files: m.files.map((f) => f.name), bytes: m.files.reduce((n, f) => n + f.bytes, 0) });
    } catch { /* unreadable manifest: not a bundle */ }
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** Hash-chained audit log: ${DATA}\audit\<company>.ndjson (`dataDir` = ${DATA}). */
export const auditFile = (dataDir: string, company: string) => path.join(dataDir, 'audit', `${company.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.ndjson`);
const readChain = (file: string): ChainEntry[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ChainEntry) : []);

export interface AuditStatus { file: string; entries: number; verdict: ChainVerdict; lastAt: string | null }
export function auditStatus(file: string): AuditStatus {
  const e = readChain(file);
  return { file, entries: e.length, verdict: verifyChain(e), lastAt: e.length ? e[e.length - 1]!.at : null };
}

/** Append new Paperclip activity events to the hash-chained audit file. Refuses to append to a broken chain. */
export async function exportAudit(api: PaperclipApi, companyName: string, file: string): Promise<{ added: number; total: number }> {
  const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === companyName);
  if (!company) throw new Error(`company "${companyName}" not found`);
  const existing = readChain(file);
  const v = verifyChain(existing);
  if (!v.ok) throw new Error(`existing audit file is broken at entry ${v.brokenAt}: ${v.reason}. Not appending.`);
  const seen = new Set(existing.map((e) => (e.event as { id?: string }).id));
  const events = asList<{ id: string; createdAt: string }>(await api.request('GET', `/companies/${company.id}/activity?limit=5000`), 'items')
    .filter((e) => !seen.has(e.id)).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
  if (events.length === 0) return { added: 0, total: existing.length };
  const added = extendChain(events.map((e) => ({ at: e.createdAt, event: e })), existing[existing.length - 1]);
  mkdirSync(path.dirname(file), { recursive: true });
  if (existing.length === 0) writeFileSync(file, '');
  appendFileSync(file, added.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { added: added.length, total: existing.length + added.length };
}
