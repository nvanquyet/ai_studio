import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recordChange, readReport } from '../src/ops/changeReport.js';

let tmp = '';
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

describe('change report', () => {
  it('creates the file with a header and appends entries', () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'cr-'));
    const at = new Date(2026, 11, 15, 9, 30);
    const file = recordChange(tmp, 'demo', { at, area: 'config', actor: 'CTO (console)', action: 'profile changed', details: ['lean -> standard'] });
    recordChange(tmp, 'demo', { at, area: 'config', actor: 'CTO (console)', action: 'test command changed' });
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/^# Change report - demo/);
    expect(text).toContain('## 2026-12-15 09:30 - config: profile changed');
    expect(text).toContain('- lean -> standard');
    expect(text).toContain('config: test command changed');
    expect(readReport(tmp, 'demo').text).toBe(text);
  });

  it('does not write the same entry twice in a row (double click, retried request)', () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'cr-'));
    const e = { at: new Date(2026, 11, 15, 9, 30), area: 'accounts' as const, actor: 'CTO (console)', action: 'login started for account gemini-main' };
    const file = recordChange(tmp, null, e);
    recordChange(tmp, null, e);
    expect(readFileSync(file, 'utf8').match(/login started/g)).toHaveLength(1);
    recordChange(tmp, null, { ...e, at: new Date(2026, 11, 15, 9, 31) });
    expect(readFileSync(file, 'utf8').match(/login started/g)).toHaveLength(2);
  });
});
