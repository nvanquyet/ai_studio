import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBundle, pruneBundles, restoreBundle, verifyBundle } from '../src/index.js';

const PASS = 'a long test passphrase';
let root: string; let src: string; let out: string;
const T = (s: string) => new Date(`2026-12-14T${s}Z`);

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aistudio-bundle-'));
  src = path.join(root, 'src'); out = path.join(root, 'out');
  mkdirSync(src);
  writeFileSync(path.join(src, 'master.key'), Buffer.from('0123456789abcdef0123456789abcdef'));
  writeFileSync(path.join(src, 'db.sql.gz'), Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3, 250, 251, 252]));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sources = () => [{ name: 'master.key', path: path.join(src, 'master.key') }, { name: 'db.sql.gz', path: path.join(src, 'db.sql.gz') }];

describe('backup bundle', () => {
  it('creates an encrypted bundle whose files do not contain the plaintext', () => {
    const { dir, manifest } = createBundle(sources(), out, PASS, T('10:00:00'));
    expect(manifest.files.map((f) => f.name)).toEqual(['master.key', 'db.sql.gz']);
    expect(readFileSync(path.join(dir, 'master.key.enc')).includes(Buffer.from('0123456789abcdef'))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['db.sql.gz.enc', 'manifest.json', 'master.key.enc']);
  });

  it('verifies with the right passphrase and reports a wrong one', () => {
    const dir = path.join(out, readdirSync(out)[0]!);
    expect(verifyBundle(dir, PASS)).toMatchObject({ ok: true, problems: [] });
    const bad = verifyBundle(dir, 'not the passphrase!!');
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]).toMatch(/wrong passphrase/);
  });

  it('restores byte-identical files into an empty directory', () => {
    const dir = path.join(out, readdirSync(out)[0]!);
    const to = path.join(root, 'restored');
    restoreBundle(dir, PASS, to);
    expect(readFileSync(path.join(to, 'master.key')).equals(readFileSync(path.join(src, 'master.key')))).toBe(true);
    expect(readFileSync(path.join(to, 'db.sql.gz')).equals(readFileSync(path.join(src, 'db.sql.gz')))).toBe(true);
  });

  it('refuses to restore into a non-empty directory', () => {
    const dir = path.join(out, readdirSync(out)[0]!);
    expect(() => restoreBundle(dir, PASS, path.join(root, 'restored'))).toThrow(/non-empty/);
  });

  it('names the file that was tampered with, missing, or whose manifest is gone', () => {
    const { dir } = createBundle(sources(), out, PASS, T('11:00:00'));
    const f = path.join(dir, 'db.sql.gz.enc');
    const b = readFileSync(f); writeFileSync(f, Buffer.concat([b.subarray(0, b.length - 1), Buffer.from([b[b.length - 1]! ^ 1])]));
    expect(verifyBundle(dir, PASS).problems.join()).toMatch(/db\.sql\.gz: encrypted file changed/);
    rmSync(path.join(dir, 'master.key.enc'));
    expect(verifyBundle(dir, PASS).problems.join()).toMatch(/master\.key: encrypted file is missing/);
    rmSync(path.join(dir, 'manifest.json'));
    expect(verifyBundle(dir, PASS).problems).toEqual(['manifest.json is missing']);
    expect(() => restoreBundle(dir, PASS, path.join(root, 'r2'))).toThrow(/failed verification/);
  });

  it('rejects unsafe file names and an existing bundle folder', () => {
    expect(() => createBundle([{ name: '../evil', path: path.join(src, 'master.key') }], out, PASS, T('12:00:00'))).toThrow(/unsafe/);
    expect(() => createBundle(sources(), out, PASS, T('10:00:00'))).toThrow(/already exists/);
  });

  it('prunes to the newest N bundles and leaves foreign folders alone', () => {
    createBundle(sources(), out, PASS, T('13:00:00'));
    createBundle(sources(), out, PASS, T('14:00:00'));
    mkdirSync(path.join(out, 'not-a-bundle'));
    const dropped = pruneBundles(out, 2);
    expect(dropped.length).toBeGreaterThan(0);
    const left = readdirSync(out).filter((n) => n !== 'not-a-bundle');
    // 10:00 is dropped; 11:00 lost its manifest earlier so it is not recognised as a bundle and is left alone
    expect(left.sort()).toEqual(['20261214T110000Z', '20261214T130000Z', '20261214T140000Z']);
    expect(readdirSync(out)).toContain('not-a-bundle');
  });
});
