import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { projectSchema, studioSchema } from '../src/config.js';
import { attachProject, createProjectFiles, detectEngine, inspectRepo, type ProjectFilesContext } from '../src/console/newProject.js';
import { createAuth } from '../src/console/auth.js';
import { realGit } from '../src/gate/git.js';
import { expandVars, pathVarsFor, readRoots, saveRoot } from '../src/paths.js';

let tmp = '';
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ''; });

/**
 * The real layout: <WorkSpace>\Personal\ai-studio is the studio; the games sit next to Personal, in <WorkSpace>\<Game>.
 * Returns the context plus helpers to make game folders.
 */
const mk = (roots: Record<string, string> = {}) => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'np-'));
  const workspace = path.join(tmp, 'WorkSpace');
  const personal = path.join(workspace, 'Personal');
  const configDir = path.join(personal, 'ai-studio', 'config');
  mkdirSync(path.join(configDir, 'projects'), { recursive: true });
  const reference = path.join(workspace, 'Finished_Game');
  const studio = studioSchema.parse({
    version: 1, company: { name: 'S' }, providers: { claude: { maxConcurrent: 1 } }, readOnlyReferences: [reference],
    departments: [{ id: 'pmo', name: 'PMO', adapter: 'claude_local', account: 'claude-main', roles: [{ id: 'producer', title: 'Producer' }] }],
    profiles: { lean: ['pmo'] },
  });
  const resolved = Object.fromEntries(Object.entries(roots).map(([k, v]) => [k, v.replace('<ws>', workspace)]));
  const base = pathVarsFor(configDir, {}, resolved);
  const o: ProjectFilesContext = { configDir, studio, vars: base, saveRoot: (n, d) => pathVarsFor(configDir, {}, saveRoot(base.DATA, n, d)) };
  const game = (name: string, opts: { git?: string; unitySub?: string } = {}) => {
    const dir = path.join(workspace, name);
    mkdirSync(dir, { recursive: true });
    if (opts.unitySub) { mkdirSync(path.join(dir, opts.unitySub, 'ProjectSettings'), { recursive: true }); writeFileSync(path.join(dir, opts.unitySub, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.23f1\n'); }
    writeFileSync(path.join(dir, '.gitignore'), 'Library/\n');
    if (opts.git) {
      realGit(dir, ['init', '-q', '-b', opts.git]); realGit(dir, ['add', '-A']);
      realGit(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '-m', 'init']);
    }
    return dir;
  };
  return { o, workspace, personal, configDir, reference, game };
};

describe('createProjectFiles', () => {
  it('scaffolds the repo, writes a valid project config and imports the GDD', () => {
    const { o } = mk();
    const r = createProjectFiles({ id: 'game-x', name: 'Game X', engine: 'unity', engineVersion: '6000.3 LTS', profile: 'lean', brief: 'A puzzle game.', gddText: '# GDD\nmatch gems', gddName: 'gdd.md', mcp: [{ name: 'unity-mcp', url: 'http://localhost:8080/mcp' }] }, o);
    const raw = parse(readFileSync(r.configFile, 'utf8'));
    expect(raw.repo).toBe('${PROJECTS}' + path.sep + 'game-x');
    const cfg = projectSchema.parse(expandVars(raw, o.vars));
    expect(cfg.engine).toBe('unity'); expect(cfg.engineVersion).toBe('6000.3 LTS'); expect(cfg.mcp[0]!.name).toBe('unity-mcp'); expect(cfg.mode).toBe('managed');
    expect(readFileSync(path.join(r.repo, 'design/gdd/00-imported.md'), 'utf8')).toContain('match gems');
    expect(readFileSync(path.join(r.repo, 'CLAUDE.md'), 'utf8')).toContain('Unity 6000.3 LTS');
    expect(JSON.parse(readFileSync(path.join(r.repo, '.mcp.json'), 'utf8')).mcpServers['unity-mcp'].url).toBe('http://localhost:8080/mcp');
    expect(existsSync(path.join(r.repo, '.git'))).toBe(true);
  });
  it('refuses ids the config schema would refuse, unknown engines and duplicates', () => {
    const { o } = mk(); const base = { name: 'X', engine: 'godot', profile: 'lean', mcp: [] };
    expect(() => createProjectFiles({ ...base, id: 'Bad Id' }, o)).toThrow(/Project id/);
    expect(() => createProjectFiles({ ...base, id: '2048-clone' }, o)).toThrow(/Project id/); // the old wizard accepted this, then the loader refused it
    expect(() => createProjectFiles({ ...base, id: 'a'.repeat(33) }, o)).toThrow(/Project id/);
    expect(() => createProjectFiles({ ...base, id: 'ok-id', engine: 'nope' }, o)).toThrow(/Unknown engine/);
    createProjectFiles({ ...base, id: 'ok-id' }, o);
    expect(() => createProjectFiles({ ...base, id: 'ok-id' }, o)).toThrow(/already exists/);
  });
  it('can create the repo under a declared workspace root instead of ${PROJECTS}', () => {
    const { o, workspace } = mk({ work: '<ws>' });
    const r = createProjectFiles({ id: 'new-game', name: 'New Game', engine: 'web', profile: 'lean', mcp: [], root: 'work' }, o);
    expect(r.repo).toBe(path.join(workspace, 'new-game'));
    expect(parse(readFileSync(r.configFile, 'utf8')).repo).toBe('${ROOT:work}' + path.sep + 'new-game');
    expect(() => createProjectFiles({ id: 'other', name: 'O', engine: 'web', profile: 'lean', mcp: [], root: 'nope' }, o)).toThrow(/Unknown workspace root/);
  });
});

describe('attach an existing repo', () => {
  it('detects a Unity project in a sub-folder (the usual Unity_Project_X layout)', () => {
    const { game } = mk();
    const dir = game('HoleFit', { unitySub: 'Unity_Project_HoleFit' });
    expect(detectEngine(dir)).toEqual({ engine: 'unity', version: '6000.3.23f1', sub: 'Unity_Project_HoleFit' });
  });

  it('a folder that is not a git repo cannot be attached for agents, only watched', () => {
    const { o, game } = mk();
    const dir = game('SandOut', { unitySub: 'UnityProject_SandOut' });
    const write = inspectRepo(dir, 'write', o);
    expect(write.isGit).toBe(false);
    expect(write.problems.join(' ')).toMatch(/Not a git repository/);
    expect(write.testCommand).toContain('-projectPath "UnityProject_SandOut"');
    const watch = inspectRepo(dir, 'read-only', o);
    expect(watch.problems).toEqual([]);
    expect(watch.root).toMatchObject({ name: 'workspace', isNew: true });
  });

  it('points at the sub-folder when the git repo is the engine folder (002_Gem_Dig/Unity_Project_GemDig/.git)', () => {
    const { o, game, workspace } = mk();
    const dir = game('Gem', { unitySub: 'Unity_Project_Gem' });
    const sub = path.join(dir, 'Unity_Project_Gem');
    realGit(sub, ['init', '-q', '-b', 'main']);
    expect(inspectRepo(dir, 'write', o).problems.join(' ')).toContain(`git repo is in a sub-folder: ${sub}`);
    expect(inspectRepo(dir, 'read-only', o).notes.join(' ')).toContain('Attach that folder instead');
    expect(path.dirname(path.dirname(sub))).toBe(workspace);
  });

  it('attaches a git repo next to the studio: writes only the project file and the new root, never into the repo', () => {
    const { o, game, configDir } = mk();
    const dir = game('Bus_Up', { git: 'develop', unitySub: 'Unity_Project_Bus_Up' });
    const r = attachProject({ id: 'bus-up', name: 'Bus Up', repo: dir, profile: 'lean' }, o);
    const raw = parse(readFileSync(r.configFile, 'utf8'));
    expect(raw).toMatchObject({ repo: '${ROOT:workspace}' + path.sep + 'Bus_Up', mode: 'attached', access: 'write', baseBranch: 'develop', engine: 'unity', engineVersion: '6000.3.23f1' });
    expect(readRoots(pathVarsFor(configDir, {}, {}).DATA)).toEqual({ workspace: path.dirname(dir) });
    expect(realGit(dir, ['status', '--porcelain']).trim()).toBe(''); // nothing written into the game
    expect(existsSync(path.join(dir, 'CLAUDE.md'))).toBe(false);
    expect(r.lines.join('\n')).toMatch(/nothing was written into the repo/);
    expect(r.lines.join('\n')).toMatch(/No CLAUDE.md/);
  });

  it('refuses a folder that contains the studio itself, and a read-only reference unless attached read-only', () => {
    const { o, personal, reference, game } = mk({ work: '<ws>' });
    realGit(personal, ['init', '-q', '-b', 'main']);
    expect(inspectRepo(personal, 'write', o).problems.join(' ')).toMatch(/contains the studio's own files/);
    game('Finished_Game', { git: 'main' });
    expect(() => attachProject({ id: 'finished', name: 'Finished', repo: reference, profile: 'lean' }, o)).toThrow(/denied path.*access: read-only/);
    const r = attachProject({ id: 'finished', name: 'Finished', repo: reference, profile: 'lean', access: 'read-only' }, o);
    expect(parse(readFileSync(r.configFile, 'utf8'))).toMatchObject({ access: 'read-only', repo: '${ROOT:work}' + path.sep + 'Finished_Game' });
  });
});

describe('auth', () => {
  it('first user is the owner; wrong password fails; sessions and removal work', () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'au-'));
    const a = createAuth(tmp);
    expect(a.needsSetup()).toBe(true);
    const { sid } = a.setup('boss', 'longpassword');
    expect(a.who(sid)).toMatchObject({ name: 'boss', role: 'owner' });
    expect(() => a.setup('x', 'longpassword2')).toThrow(/Already set up/);
    expect(a.login('boss', 'wrongpassword', 'ip')).toBeNull();
    expect(a.login('BOSS', 'longpassword', 'ip')?.user.name).toBe('boss');
    a.add('viewer1', 'anotherpass1', 'viewer');
    expect(() => a.remove('boss')).toThrow(/last owner/);
    a.remove('viewer1'); expect(a.list()).toHaveLength(1);
    expect(readFileSync(path.join(tmp, 'users.json'), 'utf8')).not.toContain('longpassword');
    a.logout(sid); expect(a.who(sid)).toBeNull();
  });  it('a local account has no password: user name only, and a password is then refused', () => {
    const a = createAuth(mkdtempSync(path.join(os.tmpdir(), 'au-local-')));
    a.setup('local', '');
    expect(a.login('local', '', 'ip')?.user.name).toBe('local');
    expect(a.login('local', 'anything123', 'ip')).toBeNull();
    a.add('withpw', 'longpassword', 'viewer');
    expect(a.login('withpw', '', 'ip2')).toBeNull();
    expect(() => a.add('short', 'abc', 'viewer')).toThrow(/8 to 200/);
  });
});
