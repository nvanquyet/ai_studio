import { describe, expect, it } from 'vitest';
import { assertWorkingDir, checkWorkingDir, isInside } from '../src/pathGuard.js';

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
