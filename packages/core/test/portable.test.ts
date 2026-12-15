import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expandVars, collapseVars, pathVarsFor } from '../src/paths.js';
import { loadConfig } from '../src/loader.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const install = path.resolve(here, '../../..');
const walk = (d: string, ext: RegExp, out: string[] = []): string[] => { for (const n of readdirSync(d)) { const f = path.join(d, n); if (statSync(f).isDirectory()) { if (n !== 'node_modules') walk(f, ext, out); } else if (ext.test(n)) out.push(f); } return out; };

describe('portability: no machine-specific absolute path in config or code', () => {
  const LITERAL = /[A-Za-z]:\\+Users\\+[^\\\s'"]+/;
  it('config/*.yaml and src/**/*.ts hold no literal C:\\Users path (use ${DATA}, ${PROJECTS}, ${PERSONAL})', () => {
    const files = [...walk(path.join(install, 'config'), /\.ya?ml$/), ...walk(path.join(install, 'packages/core/src'), /\.(ts|js|html)$/)].filter((f) => !f.endsWith(path.join('skills', 'scan.ts')));
    const bad = files.filter((f) => LITERAL.test(readFileSync(f, 'utf8'))).map((f) => path.relative(install, f));
    expect(bad).toEqual([]);
  });
  it('the shipped config loads from any folder: variables follow the install location and env overrides', () => {
    const v = pathVarsFor(path.join(install, 'config'), {});
    const cfg = loadConfig(path.join(install, 'config'), (d) => readdirSync(d));
    expect(cfg.accounts.accounts['claude-main']!.home).toBe(path.join(v.DATA, 'accounts', 'claude-main'));
    expect(cfg.projects.find((p) => p.id === 'demo')!.repo).toBe(path.join(v.PROJECTS, 'demo'));
    expect(path.basename(cfg.studio.readOnlyReferences[0]!)).toBe('002_Gem_Dig');
    const moved = pathVarsFor(path.join(install, 'config'), { STUDIO_PROJECTS_ROOT: path.resolve('/elsewhere/games'), STUDIO_DATA_DIR: path.resolve('/elsewhere/data') });
    expect(expandVars({ repo: '${PROJECTS}\\demo' }, moved).repo).toBe(path.join(path.resolve('/elsewhere/games'), 'demo'));
    expect(collapseVars(path.join(moved.DATA, 'accounts', 'x'), moved)).toBe('${DATA}' + path.sep + 'accounts' + path.sep + 'x');
  });
});

describe('workspace roots: projects can live outside the studio folder', () => {
  const ws = path.resolve('/machine/WorkSpace');
  const v = pathVarsFor(path.join(ws, 'Personal', 'ai-studio', 'config'), {}, { workspace: ws, art: path.join(ws, '3D_Models') });
  it('${ROOT:name} expands from roots.yaml, and an unknown root is a clear error', () => {
    expect(expandVars({ repo: '${ROOT:workspace}\\002_Gem_Dig' }, v).repo).toBe(path.join(ws, '002_Gem_Dig'));
    expect(() => expandVars({ repo: '${ROOT:nope}\\x' }, v)).toThrow(/unknown workspace root.*roots\.yaml/);
  });
  it('a project file this machine cannot load is skipped with its reason; the rest of the config still loads', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'roots-'));
    try {
      const cfgDir = path.join(tmp, 'ai-studio', 'config');
      cpSync(path.join(install, 'config'), cfgDir, { recursive: true });
      for (const f of readdirSync(path.join(cfgDir, 'projects'))) if (f !== 'demo.yaml') rmSync(path.join(cfgDir, 'projects', f));
      writeFileSync(path.join(cfgDir, 'projects', 'far.yaml'), 'id: far\nname: Far\nrepo: ${ROOT:elsewhere}\\far\nprofile: lean\nengine: web\ntest: npm test\nmode: attached\n');
      const cfg = loadConfig(cfgDir, (d) => readdirSync(d));
      expect(cfg.projects.map((p) => p.id)).toEqual(['demo']);
      expect(cfg.projectErrors).toEqual([expect.objectContaining({ id: 'far', message: expect.stringMatching(/unknown workspace root "\$\{ROOT:elsewhere\}"/) })]);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
  it('collapse picks the deepest root, so the studio\'s own folders keep their variables', () => {
    expect(collapseVars(path.join(ws, 'HoleFit'), v)).toBe('${ROOT:workspace}' + path.sep + 'HoleFit');
    expect(collapseVars(path.join(ws, '3D_Models', 'car'), v)).toBe('${ROOT:art}' + path.sep + 'car');
    expect(collapseVars(path.join(ws, 'Personal', 'projects', 'demo'), v)).toBe('${PROJECTS}' + path.sep + 'demo');
    expect(collapseVars(path.join(ws, 'Personal', 'ai-studio', 'data', 'accounts'), v)).toBe('${DATA}' + path.sep + 'accounts');
  });
});
