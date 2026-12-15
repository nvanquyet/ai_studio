import { cpSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathVarsFor, type PathVars } from '../paths.js';

/**
 * Every folder the studio writes at run time, all under ${DATA} (gitignored, next to the account sessions):
 * change reports and forecasts, the hash-chained audit log, encrypted backups, host-job secrets (DPAPI-protected passphrase).
 * Nothing the studio produces lives next to it in the workspace any more.
 */
export interface StudioDirs { reports: string; audit: string; backups: string; secrets: string }
export const studioDirs = (dataDir: string): StudioDirs => ({
  reports: path.join(dataDir, 'reports'),
  audit: path.join(dataDir, 'audit'),
  backups: path.join(dataDir, 'backups'),
  secrets: path.join(dataDir, 'secrets'),
});

/** Where older versions wrote them: siblings of the install (`<Personal>\reports`, `\audit`, `\backups`, `\.secrets`). */
const LEGACY: readonly [legacy: string, key: keyof StudioDirs][] = [['reports', 'reports'], ['audit', 'audit'], ['backups', 'backups'], ['.secrets', 'secrets']];

const isEmptyDir = (d: string) => { try { return readdirSync(d).length === 0; } catch { return true; } };

/**
 * Move the old sibling folders into ${DATA} once. A folder whose new home already has content is left where it is and reported, never merged
 * or overwritten. Returns one line per thing done or skipped (empty when there was nothing to move).
 */
export function migrateLegacyData(personal: string, dataDir: string): string[] {
  const dirs = studioDirs(dataDir); const out: string[] = [];
  for (const [legacyName, key] of LEGACY) {
    const from = path.join(personal, legacyName); const to = dirs[key];
    if (!existsSync(from)) continue;
    if (isEmptyDir(from)) { rmSync(from, { recursive: true, force: true }); out.push(`removed empty ${from}`); continue; }
    if (existsSync(to) && !isEmptyDir(to)) { out.push(`left ${from} in place: ${to} already has content (move it by hand)`); continue; }
    rmSync(to, { recursive: true, force: true });
    try { renameSync(from, to); } catch { cpSync(from, to, { recursive: true }); rmSync(from, { recursive: true, force: true }); } // another drive
    out.push(`moved ${from} -> ${to}`);
  }
  return out;
}

const migrated = new Set<string>();
/** Path variables + runtime folders for an install, with the one-time legacy move done (once per process). */
export function studioDataFor(configDir: string): { vars: PathVars; dirs: StudioDirs; migrated: string[] } {
  const vars = pathVarsFor(configDir);
  let lines: string[] = [];
  if (!migrated.has(vars.DATA)) { migrated.add(vars.DATA); lines = migrateLegacyData(vars.PERSONAL, vars.DATA); }
  return { vars, dirs: studioDirs(vars.DATA), migrated: lines };
}
