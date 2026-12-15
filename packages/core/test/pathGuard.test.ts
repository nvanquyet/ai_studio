import { describe, expect, it } from 'vitest';
import { assertWorkingDir, checkProject, checkWorkingDir, isInside, projectGuard, worktreeDirOf } from '../src/pathGuard.js';
import { projectSchema, studioSchema } from '../src/config.js';
import { pathVarsFor } from '../src/paths.js';

const PERSONAL = 'C:\\Users\\QuyetNV\\WorkSpace\\Personal';
const opts = {
  allowedRoots: [`${PERSONAL}\\projects`],
  deniedPaths: ['C:\\Users\\QuyetNV\\WorkSpace\\002_Gem_Dig'],
};

describe('path guard', () => {
  it('allows a project folder below the allowed root', () => {
    expect(checkWorkingDir(`${PERSONAL}\\projects\\sandbox`, opts)).toEqual({ ok: true });
    expect(checkWorkingDir(`${PERSONAL}\\projects\\game-a\\worktrees\\task-1`, opts)).toEqual({ ok: true });
  });

  it('refuses the allowed root itself', () => {
    expect(checkWorkingDir(`${PERSONAL}\\projects`, opts).ok).toBe(false);
  });

  it('refuses the read-only reference project', () => {
    const v = checkWorkingDir('C:\\Users\\QuyetNV\\WorkSpace\\002_Gem_Dig\\Unity_Project_GemDig', opts);
    expect(v.ok).toBe(false);
  });

  it('refuses a denied path even when it is also under an allowed root', () => {
    const strict = { allowedRoots: ['C:\\Users\\QuyetNV\\WorkSpace'], deniedPaths: ['C:\\Users\\QuyetNV\\WorkSpace\\002_Gem_Dig'] };
    expect(checkWorkingDir('C:\\Users\\QuyetNV\\WorkSpace\\002_Gem_Dig\\x', strict).ok).toBe(false);
    expect(checkWorkingDir('C:\\Users\\QuyetNV\\WorkSpace\\Personal\\projects\\x', strict).ok).toBe(true);
  });

  it('refuses sibling folders and the vendor folder', () => {
    expect(checkWorkingDir(`${PERSONAL}\\vendor\\paperclip`, opts).ok).toBe(false);
    expect(checkWorkingDir(`${PERSONAL}\\ai-studio`, opts).ok).toBe(false);
  });

  it('is not fooled by a prefix-sharing sibling (projects-evil)', () => {
    expect(checkWorkingDir(`${PERSONAL}\\projects-evil\\x`, opts).ok).toBe(false);
  });

  it('is not fooled by .. traversal', () => {
    expect(checkWorkingDir(`${PERSONAL}\\projects\\sandbox\\..\\..\\vendor`, opts).ok).toBe(false);
    expect(checkWorkingDir(`${PERSONAL}\\projects\\..\\..\\002_Gem_Dig`, opts).ok).toBe(false);
  });

  it('refuses relative and empty paths', () => {
    expect(checkWorkingDir('projects\\sandbox', opts).ok).toBe(false);
    expect(checkWorkingDir('', opts).ok).toBe(false);
  });

  it('assertWorkingDir throws with the reason', () => {
    expect(() => assertWorkingDir('C:\\Windows', opts)).toThrow(/path guard/);
  });

  it('isInside is case-insensitive on Windows and true for the folder itself', () => {
    if (process.platform === 'win32') expect(isInside('C:\\A\\B', 'c:\\a\\b\\C')).toBe(true);
    expect(isInside('C:\\A\\B', 'C:\\A\\B')).toBe(true);
  });
});

describe('project paths with workspace roots (projects outside the studio)', () => {
  const WS = 'C:\\Users\\QuyetNV\\WorkSpace';
  const studio = studioSchema.parse({
    version: 1, company: { name: 'S' }, providers: { claude: { maxConcurrent: 1 } }, readOnlyReferences: [`${WS}\\002_Gem_Dig`],
    departments: [{ id: 'pmo', name: 'PMO', adapter: 'claude_local', account: 'acc', roles: [{ id: 'producer', title: 'Producer' }] }], profiles: { lean: ['pmo'] },
  });
  const vars = pathVarsFor(`${PERSONAL}\\ai-studio\\config`, {}, { workspace: WS });
  const proj = (o: Record<string, unknown>) => projectSchema.parse({ version: 1, id: 'game', name: 'P', engine: 'unity', test: { command: 'x' }, ...o });

  it('a game next to the studio is allowed once its root is declared', () => {
    expect(checkProject(proj({ repo: `${WS}\\HoleFit` }), studio, vars)).toEqual([]);
    const noRoot = pathVarsFor(`${PERSONAL}\\ai-studio\\config`, {}, {});
    expect(checkProject(proj({ repo: `${WS}\\HoleFit` }), studio, noRoot).join(' ')).toMatch(/not below an allowed root/);
  });

  it('never the studio, its data or vendor, nor a parent folder that contains them', () => {
    const g = projectGuard(studio, vars);
    expect(checkWorkingDir(`${PERSONAL}\\ai-studio\\packages`, g)).toMatchObject({ ok: false, reason: expect.stringMatching(/inside the studio/) });
    expect(checkWorkingDir(`${PERSONAL}\\vendor\\paperclip`, g).ok).toBe(false);
    expect(checkWorkingDir(PERSONAL, g)).toMatchObject({ ok: false, reason: expect.stringMatching(/contains the studio/) });
    expect(checkWorkingDir(`${PERSONAL}\\projects\\demo`, g)).toEqual({ ok: true });
  });

  it('a read-only reference: refused for agents with a hint, allowed as a watched read-only project', () => {
    expect(checkProject(proj({ repo: `${WS}\\002_Gem_Dig` }), studio, vars).join(' ')).toMatch(/denied path.*access: read-only/);
    expect(checkProject(proj({ repo: `${WS}\\002_Gem_Dig`, access: 'read-only' }), studio, vars)).toEqual([]);
    expect(checkProject(proj({ repo: PERSONAL, access: 'read-only' }), studio, vars).join(' ')).toMatch(/overlaps the studio/);
  });

  it('worktrees: one default for everyone, never inside the repo', () => {
    expect(worktreeDirOf(proj({ id: 'hole-fit', repo: `${WS}\\HoleFit` }), vars)).toBe(`${PERSONAL}\\projects\\_worktrees\\hole-fit`);
    expect(checkProject(proj({ repo: `${WS}\\HoleFit`, worktreeDir: `${WS}\\HoleFit\\_wt` }), studio, vars).join(' ')).toMatch(/outside the repo/);
    expect(checkProject(proj({ repo: `${WS}\\HoleFit`, worktreeDir: `${WS}\\_wt\\hole-fit` }), studio, vars)).toEqual([]);
  });
});
