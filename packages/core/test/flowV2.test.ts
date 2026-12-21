import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';
import { loadConfig } from '../src/loader.js';
import { pathVarsFor, type PathVars } from '../src/paths.js';
import { projectSchema } from '../src/config.js';
import { layoutDirs, layoutPaths, testPathsOf, unityDirName, flowDirOf } from '../src/layout.js';
import { checkInput, sections } from '../src/agency/inputCheck.js';
import { BREAKER, bump, classifyError, errorKey, hourBudget } from '../src/agency/guards.js';
import { preflight, preflightMarkdown, type PreflightIo } from '../src/agency/preflight.js';
import { roadmap, validatePlan } from '../src/agency/roadmap.js';
import { emptyState } from '../src/agency/state.js';
import { routesFor } from '../src/accounts.js';
import { initLayout } from '../src/studioLayout/scaffold.js';
import { installUnityTemplates, unityCommands } from '../src/studioLayout/unity.js';
import { mcpJson, mcpStatus, presetServers, startMcp } from '../src/studioLayout/mcp.js';
import { setReportDir, writeStepReport } from '../src/ops/changeReport.js';
import { buildBundle, buildPrompt, checkReadable } from '../src/review/agyReview.mjs';
import { GENERIC_METHOD, productionMethod } from '../src/agency/planner.js';

const configDir = path.resolve(import.meta.dirname, '../../../config');
const cfg = loadConfig(configDir, readdirSync);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studio-flow-v2-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

export const BRIEF = `# Master Brief
## Game
Gem Dig: tap tiles to dig down and collect gems before the pickaxe breaks.
## Platform
Android and iOS portrait, Unity 6000.3.23f1.
## Scope of this run
A vertical slice: one level playable start to end.
## Out of scope
Monetisation, online features, store release.
## Definition of done
EditMode tests green, the playthrough wins level 1, 3 screenshots in Screenshots/playthrough.
`;
export const GDD = `# GDD
## Core loop
Tap a tile -> it breaks -> gems fall into the bag -> dig deeper.
## Rules and numbers
- Pickaxe durability 30 taps. Stone tile 2 taps, dirt 1 tap.
## Win / lose
Win: collect 10 gems. Lose: durability reaches 0.
## Controls
Tap a tile to dig it.
## Screens
HUD with gems and durability, result popup, main menu.
## Content
1 level, 3 tile types, 2 gem types, 3 UI screens.
## Acceptance criteria
- AC-1 tapping dirt removes it in one tap
- AC-2 durability decreases by 1 per tap
- AC-3 the result popup shows win after 10 gems
## Milestones
M1 playable slice with placeholder shapes.
`;

describe('layout paths', () => {
  const l = { root: path.join(tmp, 'G'), project: 'Project', unity: 'UNITY_PROJECT_GEM', modeling: 'Modeling', uiux: 'UI-UX', screenshots: 'Screenshots', reports: 'Reports' };
  it('maps every folder of ROOT and creates nothing else', () => {
    const p = layoutPaths(l);
    expect(p.unity).toBe(path.join(tmp, 'G', 'Project', 'UNITY_PROJECT_GEM'));
    expect(p.uiDemo).toBe(path.join(tmp, 'G', 'UI-UX', 'Demo UI'));
    expect(p.flow('gem')).toBe(path.join(tmp, 'G', '.studio', '_flows', 'gem'));
    expect(layoutDirs(l)).toContain(path.join('Modeling', '3D', 'Blender'));
    expect(layoutDirs(l).every((d) => !path.isAbsolute(d) && !d.startsWith('..'))).toBe(true);
    expect(unityDirName('Gem Dig 2!')).toBe('UNITY_PROJECT_GEM_DIG_2');
    expect(flowDirOf({ id: 'x' }, path.join(tmp, 'P'))).toBe(path.join(tmp, 'P', '_flows', 'x'));
  });
  it('chooses the QA test paths: explicit, layout Unity folder, the single Unity folder found, else everything', () => {
    expect(testPathsOf({ repo: 'r', layout: undefined, flow: { testPaths: ['A/**'] } as never })).toEqual(['A/**']);
    expect(testPathsOf({ repo: 'r', layout: l, flow: undefined })).toEqual(['UNITY_PROJECT_GEM/**']);
    expect(testPathsOf({ repo: 'r', layout: undefined, flow: undefined }, () => ['UNITY_PROJECT_BLINDSHIFT', 'docs'])).toEqual(['UNITY_PROJECT_BLINDSHIFT/**']);
    expect(testPathsOf({ repo: 'r', layout: undefined, flow: undefined }, () => ['src'])).toEqual(['**']);
  });
});

describe('input check', () => {
  it('accepts a complete brief and GDD (English or Vietnamese headings)', () => {
    expect(checkInput({ brief: BRIEF, gdd: GDD }).ok).toBe(true);
    const vn = GDD.replace('## Core loop', '## Vòng lặp chơi').replace('## Acceptance criteria', '## Tiêu chí nghiệm thu');
    expect(checkInput({ brief: BRIEF, gdd: vn }).ok).toBe(true);
  });
  it('names every missing or empty section; TODO counts as missing; numbers are required where they matter', () => {
    const r = checkInput({ brief: BRIEF.replace(/## Out of scope[\s\S]*?## Definition/, '## Definition'), gdd: GDD.replace('Pickaxe durability 30 taps. Stone tile 2 taps, dirt 1 tap.', 'TODO') });
    expect(r.ok).toBe(false);
    expect(r.missing.map((m) => m.doc + ':' + m.id)).toEqual(expect.arrayContaining(['brief:out', 'gdd:rules']));
    const few = checkInput({ brief: BRIEF, gdd: GDD.replace('- AC-3 the result popup shows win after 10 gems\n', '') });
    expect(few.missing.map((m) => m.id)).toContain('acceptance');
    expect(sections('# A\ntext\n## B\nmore').map((s) => s.title)).toEqual(['A', 'B']);
  });
});

describe('loop guards', () => {
  it('classifies quota and down errors and keys repeated faults the same', () => {
    expect(classifyError('Error: You hit your limit, resets 5pm')).toBe('quota');
    expect(classifyError('spawn codex ENOENT')).toBe('down');
    expect(classifyError('Not logged in. Please run /login')).toBe('down');
    expect(classifyError('TypeError: x is undefined')).toBe('other');
    expect(errorKey('AIG-12 failed at 3f2a9c1 after 34s')).toBe(errorKey('AIG-7 failed at 99aa00b after 2s'));
  });
  it('counts the same error in a row, ignores benign control flow, and budgets runs per hour', () => {
    let s = bump(undefined, 'Planner failed: bad JSON');
    s = bump(s, 'Planner failed: bad JSON');
    expect(s).toMatchObject({ count: 2 });
    expect(bump(s, 'Paused or Client input changed')).toBe(s);
    expect(bump(s, 'another error')).toMatchObject({ count: 1 });
    expect(BREAKER.project).toBeGreaterThan(BREAKER.card);
    const now = 10_000_000;
    expect(hourBudget([now - 3_700_000, now - 10, now - 20], 2, now)).toEqual({ log: [now - 10, now - 20], allowed: false });
    expect(hourBudget(undefined, 2, now).allowed).toBe(true);
  });
});

describe('CTO plan validation', () => {
  const p = projectSchema.parse({ version: 1, repo: path.join(tmp, 'r'), id: 'game', name: 'T', profile: 'production', engine: 'none', test: { command: 'node --version' } });
  const routes = routesFor(cfg.studio, cfg.accounts, p);
  const item = (id: string, phase: number) => ({ id, title: 'Task ' + id, department: 'engineering', phase, after: [], body: 'AC-1: tests green', review: [] });
  it('needs only the current phase in detail, later phases are optional', () => {
    const plan = roadmap.parse({ items: [item('WP-001', 1), item('WP-002', 1)] });
    expect(() => validatePlan(plan, routes, emptyState(), [])).not.toThrow();
    const s = { ...emptyState(), phase: 2 };
    expect(() => validatePlan(plan, routes, s, [])).toThrow(/Missing phase 2/);
  });
  it('reads the method from the project, or falls back to the generic engine-neutral one', () => {
    const repo = path.join(tmp, 'm'); mkdirSync(path.join(repo, 'design'), { recursive: true });
    expect(productionMethod(repo, 'design/PRODUCTION_METHOD.md')).toBe(GENERIC_METHOD);
    writeFileSync(path.join(repo, 'design', 'PRODUCTION_METHOD.md'), 'Slices for this game');
    expect(productionMethod(repo, 'design/PRODUCTION_METHOD.md')).toBe('Slices for this game');
    expect(productionMethod(repo, '../outside.md')).toBe(GENERIC_METHOD);
    expect(GENERIC_METHOD).not.toMatch(/card|deck|suit/i);
  });
});

describe('reviewer', () => {
  it('adds the project rubric and opens images of the shared art folders by absolute path, nothing else outside the repo', () => {
    const repo = path.join(tmp, 'rv'); const art = path.join(tmp, 'rvart');
    mkdirSync(repo, { recursive: true }); mkdirSync(art, { recursive: true });
    const img = path.join(art, 'hero.png');
    expect(checkReadable(repo, img, [art])).toMatchObject({ ok: true, image: true });
    expect(checkReadable(repo, path.join(art, 'notes.txt'), [art]).ok).toBe(false);
    expect(checkReadable(repo, img).ok).toBe(false);
    const b = buildBundle(repo, [img], () => null, undefined, () => true, [art]);
    expect(b.images).toHaveLength(1);
    const prompt = buildPrompt({ title: 't', description: 'd', bundle: b, rubric: 'MUST: gems readable at 64 px' });
    expect(prompt).toMatch(/Project rubric[\s\S]*gems readable at 64 px/);
    expect(prompt).not.toMatch(/suits or ranks|card size/);
  });
});

describe('MCP', () => {
  it('writes .mcp.json from presets and reports status without starting anything', async () => {
    const servers = presetServers(['unity-mcp', 'blender-mcp']);
    expect(servers.map((s) => s.name)).toEqual(['UnityMCP', 'blender']);
    const json = JSON.parse(mcpJson(servers));
    expect(Object.keys(json.mcpServers)).toEqual(['UnityMCP', 'blender']);
    const st = await mcpStatus(servers, { http: async () => null, which: () => true });
    expect(st.find((s) => s.name === 'UnityMCP')).toMatchObject({ ok: false, kind: 'http' });
    expect(st.find((s) => s.name === 'blender')).toMatchObject({ ok: true, kind: 'stdio' });
    const launched: string[] = [];
    startMcp(servers, tmp, (cmd) => launched.push(cmd));
    expect(launched.length).toBeLessThanOrEqual(1);
  });
});

describe('Unity steps', () => {
  it('creates with the exact editor, then installs packages and runs the setup and tests', () => {
    const cmds = unityCommands('6000.3.23f1', ['com.unity.inputsystem']);
    expect(cmds.map((c) => c.label)).toHaveLength(3);
    expect(cmds[0]!.args).toEqual(expect.arrayContaining(['create', '--version', '6000.3.23f1']));
    expect(cmds[1]!.args.join(' ')).toMatch(/com\.unity\.inputsystem/);
  });
});

describe('scaffold (studio layout init)', () => {
  const root = path.join(tmp, 'Games', 'GemDig2');
  const data = path.join(tmp, 'data');
  let roots: Record<string, string> = {};
  const vars = (): PathVars => ({ ...pathVarsFor(configDir), DATA: data, PROJECTS: path.join(tmp, 'projects'), roots });
  const ctx = () => ({ configDir, studio: cfg.studio, vars: vars(), saveRoot: (n: string, d: string) => { roots = { ...roots, [n]: d }; return vars(); } });
  afterAll(() => setReportDir('gem-dig-2', null));

  it('refuses bad input before touching the disk', () => {
    expect(() => initLayout({ root: 'relative', name: 'Game', unityVersion: '6000.3.23f1' }, ctx())).toThrow(/absolute/);
    expect(() => initLayout({ root, name: 'Game', unityVersion: '6000.3' }, ctx())).toThrow(/exact editor version/);
    expect(() => initLayout({ root: path.join(vars().STUDIO_ROOT, 'x'), name: 'Game', unityVersion: '6000.3.23f1' }, ctx())).toThrow(/inside the studio/);
    expect(existsSync(root)).toBe(false);
  });

  it('creates the tree, the repo with docs/skills/agents/MCP, the config in ROOT/.studio and a setup report', () => {
    const r = initLayout({ root, name: 'Gem Dig 2', unityVersion: '6000.3.23f1', baseBranch: 'develop', brief: BRIEF, gdd: GDD, mcp: ['unity-mcp', 'blender-mcp'] }, ctx());
    expect(r.id).toBe('gem-dig-2');
    expect(readdirSync(root).sort()).toEqual(['.studio', 'Modeling', 'Project', 'Reports', 'Screenshots', 'UI-UX']);
    for (const f of ['CLAUDE.md', 'AGENTS.md', '.gitignore', '.mcp.json', '.claude/settings.json', 'design/MASTER_BRIEF.md', 'design/gdd/GDD.md',
      'design/PRODUCTION_METHOD.md', 'design/REVIEW_RUBRIC.md', 'docs/FOLDERS.md', 'docs/unity-standards.md', 'docs/departments/engineering.md', 'tools/studio-unity.mjs']) {
      expect(existsSync(path.join(root, 'Project', f)), f).toBe(true);
    }
    expect(readFileSync(path.join(root, 'Project', 'design', 'gdd', 'GDD.md'), 'utf8')).toMatch(/AC-3/);
    // No Unity folder by hand: the real editor makes it in step 2.
    expect(existsSync(path.join(root, 'Project', 'UNITY_PROJECT_GEM_DIG_2'))).toBe(false);
    // No placeholder left unrendered.
    const claude = readFileSync(path.join(root, 'Project', 'CLAUDE.md'), 'utf8');
    expect(claude).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(claude).toMatch(/UNITY_PROJECT_GEM_DIG_2/);
    // Committed on the base branch, clean.
    const git = (...a: string[]) => execFileSync('git', a, { cwd: r.repo, encoding: 'utf8' }).trim();
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('develop');
    expect(git('status', '--porcelain')).toBe('');
    // Config: in ROOT/.studio, ${ROOT:id} paths, strict input, layout.
    expect(r.configFile.startsWith(path.join(root, '.studio'))).toBe(true);
    const y = parse(readFileSync(r.configFile, 'utf8'));
    expect(y.repo).toBe('${ROOT:gem-dig-2}' + path.sep + 'Project');
    expect(y.flow).toMatchObject({ inputCheck: 'strict', testPaths: ['UNITY_PROJECT_GEM_DIG_2/**'] });
    expect(JSON.parse(readFileSync(path.join(root, '.studio', 'layout.json'), 'utf8'))).toMatchObject({ id: 'gem-dig-2', unity: 'UNITY_PROJECT_GEM_DIG_2' });
    expect(roots['gem-dig-2']).toBe(root);
    // Every step is in ROOT/Reports.
    expect(r.report.startsWith(path.join(root, 'Reports'))).toBe(true);
    expect(readFileSync(path.join(root, 'Reports', 'CHANGES.md'), 'utf8')).toMatch(/Layout created for Gem Dig 2/);
    expect(readFileSync(path.join(root, 'Reports', 'history.jsonl'), 'utf8').trim().split('\n').length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it('is safe to run again: adds only what is missing and never overwrites', () => {
    const brief = path.join(root, 'Project', 'design', 'MASTER_BRIEF.md');
    writeFileSync(brief, 'edited by the client');
    rmSync(path.join(root, 'UI-UX', 'Details'), { recursive: true });
    const r = initLayout({ root, name: 'Gem Dig 2', unityVersion: '6000.3.23f1', baseBranch: 'develop' }, ctx());
    expect(readFileSync(brief, 'utf8')).toBe('edited by the client');
    expect(existsSync(path.join(root, 'UI-UX', 'Details'))).toBe(true);
    expect(r.kept.length).toBeGreaterThan(10);
    expect(() => initLayout({ root, name: 'Other', id: 'other-game', unityVersion: '6000.3.23f1' }, ctx())).toThrow(/already holds game/);
  }, 60_000);

  it('refuses to adopt loose files in Project/', () => {
    const r2 = path.join(tmp, 'Games', 'Loose');
    mkdirSync(path.join(r2, 'Project'), { recursive: true });
    writeFileSync(path.join(r2, 'Project', 'old.txt'), 'x');
    expect(() => initLayout({ root: r2, name: 'Loose', unityVersion: '6000.3.23f1' }, ctx())).toThrow(/not a git repository/);
  });

  it('loads through the normal loader once ROOT is a declared workspace root', () => {
    const prior = process.env.STUDIO_DATA_DIR;
    process.env.STUDIO_DATA_DIR = data;
    try {
      mkdirSync(data, { recursive: true });
      writeFileSync(path.join(data, 'roots.yaml'), 'roots:\n  gem-dig-2: ' + JSON.stringify(root) + '\n');
      const loaded = loadConfig(configDir, readdirSync);
      const p = loaded.projects.find((x) => x.id === 'gem-dig-2');
      expect(loaded.projectErrors.filter((e) => e.id === 'gem-dig-2')).toEqual([]);
      expect(p?.repo).toBe(path.join(root, 'Project'));
      expect(p?.layout?.root).toBe(root);
    } finally { if (prior === undefined) delete process.env.STUDIO_DATA_DIR; else process.env.STUDIO_DATA_DIR = prior; }
  });

  it('installs the Unity studio tools into an editor-made project without touching game files', () => {
    const p = projectSchema.parse({ ...parse(readFileSync(path.join(root, '.studio', '_flows', 'gem-dig-2', 'config', 'projects', 'gem-dig-2.yaml'), 'utf8')), repo: path.join(root, 'Project'), layout: { root, unity: 'UNITY_PROJECT_GEM_DIG_2' } });
    const unity = path.join(root, 'Project', 'UNITY_PROJECT_GEM_DIG_2');
    mkdirSync(path.join(unity, 'Assets', '_Project', 'Scripts', 'Runtime'), { recursive: true });
    writeFileSync(path.join(unity, 'Assets', '_Project', 'Scripts', 'Runtime', 'GameInfo.cs'), '// mine');
    const r = installUnityTemplates(configDir, p);
    expect(existsSync(path.join(unity, 'Assets', '_Studio', 'Editor', 'StudioBatch.cs'))).toBe(true);
    expect(readFileSync(path.join(unity, 'Assets', '_Project', 'Scripts', 'Runtime', 'GameInfo.cs'), 'utf8')).toBe('// mine');
    expect(r.kept.some((k) => k.endsWith('GameInfo.cs'))).toBe(true);
    expect(readdirSync(path.join(unity, 'Assets', '_Project', 'Tests', 'EditMode')).some((n) => n.startsWith('GemDig2.'))).toBe(true);
  });
});

describe('preflight', () => {
  const repo = path.join(tmp, 'pf', 'Project');
  const p = projectSchema.parse({ version: 1, id: 'pf', name: 'PF', repo, profile: 'build', engine: 'unity', engineVersion: '6000.3.23f1', baseBranch: 'develop',
    test: { command: 'node tools/studio-unity.mjs test' }, layout: { root: path.join(tmp, 'pf'), unity: 'UNITY_PROJECT_PF' }, flow: { inputCheck: 'strict' } });
  const vars = { ...pathVarsFor(configDir), roots: { pf: path.join(tmp, 'pf') } };
  const io = (over: Partial<PreflightIo> = {}): PreflightIo => ({
    exists: () => true, read: (f) => f.endsWith('ProjectVersion.txt') ? 'm_EditorVersion: 6000.3.23f1' : '{"dependencies":{"com.unity.test-framework":"1"}}',
    git: (_r, a) => a[0] === 'rev-parse' && a[1] === '--abbrev-ref' ? 'develop' : a[0] === 'rev-parse' ? 'abc1234567' : '',
    which: () => true, login: () => ({ kind: 'logged_in', text: 'ok' }), mcp: async () => [], paperclip: async () => true, unityEditor: () => 'C:/Unity.exe', ...over,
  });
  it('is READY when everything is in place', async () => {
    const r = await preflight(p, cfg, vars, { brief: BRIEF, gdd: GDD, reference: '' }, io());
    expect(r.errors.map((e) => e.id)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(preflightMarkdown(r)).toMatch(/READY/);
  });
  it('blocks Start on a missing editor, a signed-out account, a dirty repo and an incomplete GDD (strict)', async () => {
    const r = await preflight(p, cfg, vars, { brief: BRIEF, gdd: '# GDD\n## Core loop\nTODO', reference: '' },
      io({ unityEditor: () => null, login: () => ({ kind: 'not_logged_in', text: 'signed out' }), git: (_r, a) => a[0] === 'status' ? ' M x.cs' : a[1] === '--abbrev-ref' ? 'develop' : 'abc' }));
    const ids = r.errors.map((e) => e.id);
    expect(r.ok).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(['unity-editor', 'clean', 'input-gdd-rules']));
    expect(ids.some((i) => i.startsWith('login-'))).toBe(true);
    expect(r.errors.every((e) => e.fix || e.detail)).toBe(true);
  });
});

describe('step reports', () => {
  it('writes one file per step and a history line, into the project Reports folder', () => {
    const dir = path.join(tmp, 'rep');
    setReportDir('rep-game', dir);
    try {
      const f = writeStepReport(path.join(tmp, 'd2'), 'rep-game', 'cto', 'CTO plan r1', 'body text');
      expect(path.dirname(path.dirname(f))).toBe(dir);
      expect(path.basename(path.dirname(f))).toBe('cto');
      expect(readFileSync(f, 'utf8')).toMatch(/body text/);
      expect(readFileSync(path.join(dir, 'history.jsonl'), 'utf8')).toMatch(/CTO plan r1/);
    } finally { setReportDir('rep-game', null); }
  });
});
