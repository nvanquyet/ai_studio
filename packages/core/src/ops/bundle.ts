import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decrypt, encrypt } from '../security/vault.js';

/**
 * Encrypted backup bundle: one folder per backup holding `<name>.enc` files and a manifest.
 * The manifest lists sha256 of both the plaintext and the ciphertext of every file, so a restore can prove that
 * what comes out is exactly what went in, and a damaged or swapped file is named instead of silently restored.
 */
export interface BundleSource { name: string; path: string }
export interface ManifestFile { name: string; plainSha256: string; encSha256: string; bytes: number }
export interface Manifest { version: 1; createdAt: string; note?: string; files: ManifestFile[] }

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const SAFE_NAME = /^[A-Za-z0-9._-]{1,80}$/;
export const MANIFEST = 'manifest.json';

export function createBundle(sources: readonly BundleSource[], outRoot: string, passphrase: string, now: Date = new Date(), note?: string): { dir: string; manifest: Manifest } {
  for (const s of sources) if (!SAFE_NAME.test(s.name)) throw new Error(`unsafe bundle file name "${s.name}"`);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const dir = path.join(outRoot, stamp);
  if (existsSync(dir)) throw new Error(`bundle ${dir} already exists`);
  mkdirSync(dir, { recursive: true });
  const files: ManifestFile[] = [];
  for (const s of sources) {
    const plain = readFileSync(s.path);
    const enc = encrypt(plain, passphrase);
    writeFileSync(path.join(dir, `${s.name}.enc`), enc);
    files.push({ name: s.name, plainSha256: sha(plain), encSha256: sha(enc), bytes: plain.length });
  }
  const manifest: Manifest = { version: 1, createdAt: now.toISOString(), ...(note ? { note } : {}), files };
  writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  return { dir, manifest };
}

export interface BundleCheck { ok: boolean; problems: string[]; manifest?: Manifest }

/** Decrypt every file in memory and compare with the manifest. Writes nothing. This is the restore test. */
export function verifyBundle(dir: string, passphrase: string): BundleCheck {
  const mpath = path.join(dir, MANIFEST);
  if (!existsSync(mpath)) return { ok: false, problems: ['manifest.json is missing'] };
  const manifest = JSON.parse(readFileSync(mpath, 'utf8')) as Manifest;
  const problems: string[] = [];
  for (const f of manifest.files) {
    const p = path.join(dir, `${f.name}.enc`);
    if (!existsSync(p)) { problems.push(`${f.name}: encrypted file is missing`); continue; }
    const enc = readFileSync(p);
    if (sha(enc) !== f.encSha256) { problems.push(`${f.name}: encrypted file changed since the backup`); continue; }
    try {
      const plain = decrypt(enc, passphrase);
      if (sha(plain) !== f.plainSha256) problems.push(`${f.name}: decrypted content does not match the recorded digest`);
    } catch (e) { problems.push(`${f.name}: ${(e as Error).message}`); }
  }
  return { ok: problems.length === 0, problems, manifest };
}

/** Restore into `toDir`, which must not exist or be empty so a restore can never overwrite live data by accident. Verifies first. */
export function restoreBundle(dir: string, passphrase: string, toDir: string): ManifestFile[] {
  const check = verifyBundle(dir, passphrase);
  if (!check.ok) throw new Error('bundle failed verification: ' + check.problems.join('; '));
  if (existsSync(toDir) && readdirSync(toDir).length > 0) throw new Error(`refusing to restore into non-empty directory ${toDir}`);
  mkdirSync(toDir, { recursive: true });
  for (const f of check.manifest!.files) writeFileSync(path.join(toDir, f.name), decrypt(readFileSync(path.join(dir, `${f.name}.enc`)), passphrase));
  return check.manifest!.files;
}

/** Keep the newest `keep` bundle folders (names sort by time), delete the rest. Only folders that contain a manifest are touched. */
export function pruneBundles(outRoot: string, keep: number): string[] {
  if (!existsSync(outRoot)) return [];
  const dirs = readdirSync(outRoot, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(path.join(outRoot, e.name, MANIFEST))).map((e) => e.name).sort();
  const drop = dirs.slice(0, Math.max(0, dirs.length - keep));
  for (const d of drop) rmSync(path.join(outRoot, d), { recursive: true, force: true });
  return drop;
}
