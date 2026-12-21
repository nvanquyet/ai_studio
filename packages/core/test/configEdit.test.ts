import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyConfigEdit, type ConfigIo } from '../src/index.js';
import { pathVarsFor } from '../src/paths.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../config');
const HOME = 'C:\\Users\\QuyetNV';
const VARS = pathVarsFor(root);

/** In-memory copy of the real config, so edits never touch the disk. */
function memIo() {
  const files = new Map<string, string>();
  for (const rel of ['studio.yaml', 'accounts.yaml', 'approval-rules.yaml']) files.set(rel, readFileSync(path.join(root, rel), 'utf8'));
  files.set('accounts.yaml', files.get('accounts.yaml') + '\n  claude-work:\n    provider: claude\n    kind: subscription\n    label: second account\n    home: C:\\Users\\QuyetNV\\.ai-studio\\accounts\\claude-work\n');
  // Real project files of this install, except those pointing at a workspace root this machine does not declare (data/roots.yaml is per PC).
  for (const f of readdirSync(path.join(root, 'projects'))) {
    const text = readFileSync(path.join(root, 'projects', f), 'utf8');
    const rootNames = [...text.matchAll(/\$\{ROOT:([a-z0-9-]+)\}/g)].map((x) => x[1]!);
    if (rootNames.every((n) => n in VARS.roots)) files.set(`projects/${f}`, text);
  }
  // A second, test-only project, so the tests never depend on which projects the real install has.
  files.set('projects/sandbox.yaml', 'version: 1\nid: sandbox\nname: Sandbox (test only)\nrepo: ${PROJECTS}\\sandbox\nengine: none\nprofile: lean\ntest:\n  command: node --version\n');
  const writes: string[] = [];
  const io: ConfigIo = {
    read: (r) => { const t = files.get(r); if (t === undefined) throw new Error('missing ' + r); return t; },
    write: (r, t) => { files.set(r, t); writes.push(r); },
    list: (d) => [...files.keys()].filter((k) => k.startsWith(d + '/')).map((k) => k.slice(d.length + 1)),
  };
  return { io, files, writes };
}

describe('applyConfigEdit', () => {
  it('switches a project to another Claude account and keeps comments in the file', () => {
    const m = memIo();
    const r = applyConfigEdit(m.io, { op: 'project-account', project: 'demo', key: 'claude', account: 'claude-work' }, HOME, VARS);
    expect(r.ok).toBe(true);
    expect(m.files.get('projects/demo.yaml')).toMatch(/claude: claude-work/);
  });
  it('rejects an account of the wrong provider and writes nothing', () => {
    const m = memIo();
    const r = applyConfigEdit(m.io, { op: 'project-account', project: 'demo', key: 'claude', account: 'codex-main' }, HOME, VARS);
    expect(r.ok).toBe(false);
    expect(m.writes).toEqual([]);
    if (!r.ok) expect(r.issues.join(' ')).toMatch(/provider "openai", not "claude"/);
  });
  it('a dedicated account with a model-specific API key: provider:model key', () => {
    const m = memIo();
    m.files.set('accounts.yaml', m.files.get('accounts.yaml') + '\n  claude-api-demo:\n    provider: claude\n    kind: api_key\n    label: key\n    secretRef: DEMO_ANTHROPIC_KEY\n');
    const r = applyConfigEdit(m.io, { op: 'project-account', project: 'sandbox', key: 'claude:claude-opus-5-5', account: 'claude-api-demo' }, HOME, VARS);
    expect(r).toMatchObject({ ok: true, changed: ['projects/sandbox.yaml'] });
    expect(m.files.get('projects/sandbox.yaml')).toMatch(/claude:claude-opus-5-5/);
  });
  it('removing an override falls back to the department default', () => {
    const m = memIo();
    expect(applyConfigEdit(m.io, { op: 'project-account', project: 'demo', key: 'openai', account: 'codex-main' }, HOME, VARS).ok).toBe(true);
    expect(m.files.get('projects/demo.yaml')).toMatch(/openai: codex-main/);
    expect(applyConfigEdit(m.io, { op: 'project-account', project: 'demo', key: 'openai', account: null }, HOME, VARS).ok).toBe(true);
    expect(m.files.get('projects/demo.yaml')).not.toMatch(/openai:/);
  });
  it('adds a new account (API key and subscription) and validates it', () => {
    const m = memIo();
    expect(applyConfigEdit(m.io, { op: 'account-upsert', id: 'claude-api-x', account: { provider: 'claude', kind: 'api_key', label: 'Anthropic key for project X', secretRef: 'X_ANTHROPIC_KEY' } }, HOME, VARS).ok).toBe(true);
    expect(m.files.get('accounts.yaml')).toMatch(/claude-api-x:/);
    expect(m.files.get('accounts.yaml')).toMatch(/# Account registry/);
    expect(applyConfigEdit(m.io, { op: 'account-upsert', id: 'claude-a2', account: { provider: 'claude', kind: 'subscription', label: 'Claude login A2', home: 'C:\\Users\\QuyetNV\\.ai-studio\\accounts\\claude-a2' } }, HOME, VARS).ok).toBe(true);
  });
  it('rejects bad accounts: shared session folder, api key without secret, bad id', () => {
    const m = memIo();
    const sub = (home: string) => ({ provider: 'claude', kind: 'subscription', label: 'dup login', home });
    expect(applyConfigEdit(m.io, { op: 'account-upsert', id: 'dup', account: sub('C:\\Users\\QuyetNV\\.claude') }, HOME, VARS).ok).toBe(false); // same session folder as claude-main
    expect(applyConfigEdit(m.io, { op: 'account-upsert', id: 'dflt', account: sub('C:\\Users\\QuyetNV\\.claude') }, HOME, VARS).ok).toBe(false);
    expect(applyConfigEdit(m.io, { op: 'account-upsert', id: 'nokey', account: { provider: 'claude', kind: 'api_key', label: 'no secret' } }, HOME, VARS).ok).toBe(false);
    expect(applyConfigEdit(m.io, { op: 'account-upsert', id: 'Bad Id', account: sub('C:\\x\\y') }, HOME, VARS).ok).toBe(false);
    expect(m.writes).toEqual([]);
  });
  it('cannot remove an account that is still in use', () => {
    const m = memIo();
    const r = applyConfigEdit(m.io, { op: 'account-remove', id: 'claude-main' }, HOME, VARS);
    expect(r.ok).toBe(false);
    expect(m.writes).toEqual([]);
  });
  it('changes a department default account (must match the provider)', () => {
    const m = memIo();
    expect(applyConfigEdit(m.io, { op: 'department-account', department: 'engineering', account: 'claude-main' }, HOME, VARS).ok).toBe(false);
    expect(applyConfigEdit(m.io, { op: 'department-account', department: 'qa', account: 'claude-work' }, HOME, VARS).ok).toBe(true);
  });
});

describe('account-rename', () => {
  it('renames the account everywhere it is used and keeps its login directory', () => {
    const m = memIo();
    const r = applyConfigEdit(m.io, { op: 'account-rename', id: 'claude-main', to: 'claude-renamed' }, HOME, VARS);
    expect(r.ok).toBe(true);
    expect(m.files.get('accounts.yaml')).toMatch(/claude-renamed:/);
    expect(m.files.get('accounts.yaml')).toMatch(/home: \$\{DATA\}.accounts.claude-main/); // saved session untouched
    expect(m.files.get('studio.yaml')).toMatch(/account: claude-renamed/);
    expect(m.files.get('studio.yaml')).not.toMatch(/account: claude-main$/m);
  });
  it('refuses unknown ids, existing targets and bad names', () => {
    const m = memIo();
    expect(applyConfigEdit(m.io, { op: 'account-rename', id: 'nope', to: 'fine-name' }, HOME, VARS).ok).toBe(false);
    expect(applyConfigEdit(m.io, { op: 'account-rename', id: 'claude-main', to: 'codex-main' }, HOME, VARS).ok).toBe(false);
    expect(applyConfigEdit(m.io, { op: 'account-rename', id: 'claude-main', to: 'Bad Name' }, HOME, VARS).ok).toBe(false);
    expect(m.writes).toEqual([]);
  });
});
