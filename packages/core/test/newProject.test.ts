import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { projectSchema } from '../src/config.js';
import { createProjectFiles } from '../src/console/newProject.js';
import { createAuth } from '../src/console/auth.js';

let tmp = '';
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ''; });
const mk = () => { tmp = mkdtempSync(path.join(os.tmpdir(), 'np-')); const personal = path.join(tmp, 'Personal'); const configDir = path.join(personal, 'ai-studio', 'config'); mkdirSync(path.join(configDir, 'projects'), { recursive: true }); return { personal, configDir, projectsRoot: path.join(personal, 'projects') }; };

describe('createProjectFiles', () => {
  it('scaffolds the repo, writes a valid project config and imports the GDD', () => {
    const o = mk();
    const r = createProjectFiles({ id: 'game-x', name: 'Game X', engine: 'unity', engineVersion: '6000.3 LTS', profile: 'lean', brief: 'A puzzle game.', gddText: '# GDD\nmatch gems', gddName: 'gdd.md', mcp: [{ name: 'unity-mcp', url: 'http://localhost:8080/mcp' }] }, o);
    const cfg = projectSchema.parse(parse(readFileSync(r.configFile, 'utf8')));
    expect(cfg.engine).toBe('unity'); expect(cfg.engineVersion).toBe('6000.3 LTS'); expect(cfg.mcp[0]!.name).toBe('unity-mcp');
    expect(readFileSync(path.join(r.repo, 'design/gdd/00-imported.md'), 'utf8')).toContain('match gems');
    expect(readFileSync(path.join(r.repo, 'CLAUDE.md'), 'utf8')).toContain('Unity 6000.3 LTS');
    expect(JSON.parse(readFileSync(path.join(r.repo, '.mcp.json'), 'utf8')).mcpServers['unity-mcp'].url).toBe('http://localhost:8080/mcp');
    expect(existsSync(path.join(r.repo, '.git'))).toBe(true);
  });
  it('refuses bad ids, unknown engines and duplicates', () => {
    const o = mk(); const base = { name: 'X', engine: 'godot', profile: 'lean', mcp: [] };
    expect(() => createProjectFiles({ ...base, id: 'Bad Id' }, o)).toThrow(/Project id/);
    expect(() => createProjectFiles({ ...base, id: 'ok-id', engine: 'nope' }, o)).toThrow(/Unknown engine/);
    createProjectFiles({ ...base, id: 'ok-id' }, o);
    expect(() => createProjectFiles({ ...base, id: 'ok-id' }, o)).toThrow(/already exists/);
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
  });
});
