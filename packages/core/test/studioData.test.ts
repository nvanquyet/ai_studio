import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateLegacyData, studioDirs } from '../src/ops/studioData.js';

let tmp = '';
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ''; });
const put = (f: string, text: string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };

describe('studio runtime data lives under ${DATA}', () => {
  it('every runtime folder is inside the data folder', () => {
    const d = studioDirs('/x/ai-studio/data');
    for (const p of Object.values(d)) expect(path.dirname(p)).toBe(path.normalize('/x/ai-studio/data'));
  });

  it('moves the old sibling folders (reports, audit, backups, .secrets) into data once', () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'sd-'));
    const personal = path.join(tmp, 'Personal'); const data = path.join(personal, 'ai-studio', 'data');
    put(path.join(personal, 'reports', '_company', 'CHANGES.md'), '# report');
    put(path.join(personal, 'audit', 'ai-game-studio.ndjson'), '{"seq":1}\n');
    mkdirSync(path.join(personal, 'backups'));                       // empty: just removed
    put(path.join(personal, '.secrets', 'backup-passphrase.dpapi'), 'protected');
    const lines = migrateLegacyData(personal, data);
    const d = studioDirs(data);
    expect(readFileSync(path.join(d.reports, '_company', 'CHANGES.md'), 'utf8')).toBe('# report');
    expect(readFileSync(path.join(d.audit, 'ai-game-studio.ndjson'), 'utf8')).toBe('{"seq":1}\n');
    expect(readFileSync(path.join(d.secrets, 'backup-passphrase.dpapi'), 'utf8')).toBe('protected');
    for (const n of ['reports', 'audit', 'backups', '.secrets']) expect(existsSync(path.join(personal, n))).toBe(false);
    expect(lines).toHaveLength(4);
    expect(migrateLegacyData(personal, data)).toEqual([]); // second run: nothing to do
  });

  it('never merges into or overwrites a data folder that already has content', () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'sd-'));
    const personal = path.join(tmp, 'Personal'); const data = path.join(personal, 'ai-studio', 'data');
    put(path.join(personal, 'audit', 'old.ndjson'), 'old');
    put(path.join(data, 'audit', 'new.ndjson'), 'new');
    const lines = migrateLegacyData(personal, data);
    expect(lines.join(' ')).toMatch(/left .*audit in place/);
    expect(readFileSync(path.join(personal, 'audit', 'old.ndjson'), 'utf8')).toBe('old');
    expect(readFileSync(path.join(data, 'audit', 'new.ndjson'), 'utf8')).toBe('new');
  });
});
