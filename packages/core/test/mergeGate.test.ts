import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalRulesSchema, changedPaths, commitAll, decideMerge, mergeBranch, type GateInput } from '../src/index.js';

const rules = approvalRulesSchema.parse({
  version: 1,
  l2: { paths: ['design/gdd/**', 'config/gameplay/**'], labels: ['gameplay-change'], budgetRatio: 0.8, securityAtLeast: 'high' },
  l0: { labels: ['bugfix'], paths: ['src/**', 'tests/**'] },
});
const base = (over: Partial<GateInput> = {}): GateInput => ({
  rules, changedPaths: ['src/a.ts'], labels: ['feature'], qa: 'pass', crossReview: 'approved', ...over,
});

describe('decideMerge (pure)', () => {
  it('L1 merges only with QA pass and approved cross-review', () => {
    expect(decideMerge(base()).action).toBe('merge');
    expect(decideMerge(base({ crossReview: 'pending' }))).toMatchObject({ action: 'blocked', level: 'L1' });
    expect(decideMerge(base({ crossReview: 'changes_requested' })).blockers[0]).toMatch(/requested changes/);
    expect(decideMerge(base({ crossReview: 'not_required' })).blockers[0]).toMatch(/required for L1/);
  });

  it('L0 needs QA but no review', () => {
    const d = decideMerge(base({ labels: ['bugfix'], crossReview: 'not_required' }));
    expect(d).toMatchObject({ action: 'merge', level: 'L0' });
  });

  it('QA failure or QA not run always blocks, at every level', () => {
    expect(decideMerge(base({ qa: 'fail' })).blockers).toContain('QA failed');
    expect(decideMerge(base({ qa: 'unknown' })).blockers).toContain('QA has not run');
    expect(decideMerge(base({ labels: ['bugfix'], qa: 'fail', crossReview: 'not_required' })).action).toBe('blocked');
  });

  it('L2 never merges without the CTO, even with perfect checks', () => {
    const d = decideMerge(base({ changedPaths: ['design/gdd/core.md'] }));
    expect(d).toMatchObject({ action: 'wait_cto', level: 'L2' });
    expect(d.reasons[0]).toMatch(/CTO-controlled/);
  });

  it('L2 merges once the CTO approved and the other checks are green', () => {
    expect(decideMerge(base({ changedPaths: ['design/gdd/core.md'], ctoApproved: true })).action).toBe('merge');
  });

  it('CTO approval does not override a failing QA or a pending review', () => {
    expect(decideMerge(base({ changedPaths: ['design/gdd/core.md'], ctoApproved: true, qa: 'fail' })).action).toBe('blocked');
    expect(decideMerge(base({ changedPaths: ['design/gdd/core.md'], ctoApproved: true, crossReview: 'pending' })).action).toBe('blocked');
  });

  it('a bugfix label cannot smuggle a gameplay file past the CTO', () => {
    const d = decideMerge(base({ labels: ['bugfix'], changedPaths: ['src/a.ts', 'config/gameplay/jump.json'], crossReview: 'not_required' }));
    expect(d.level).toBe('L2');
    expect(d.action).toBe('blocked'); // L2 needs the review first, then the CTO
  });

  it('high security findings escalate to L2', () => {
    expect(decideMerge(base({ securitySeverity: 'high' })).action).toBe('wait_cto');
  });

  it('an empty change is blocked, not merged', () => {
    expect(decideMerge(base({ changedPaths: [] })).blockers[0]).toMatch(/no changed files/);
  });
});

describe('git helpers on a real temporary repo', () => {
  let root: string; let repo: string; let wt: string;
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'aistudio-gate-'));
    repo = path.join(root, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'core.autocrlf', 'false');
    writeFileSync(path.join(repo, 'README.md'), '# t\n');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'add', '.');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '-m', 'init');
    wt = path.join(root, 'wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/one', wt, 'main');
  });
  afterAll(() => { try { git(repo, 'worktree', 'remove', '--force', wt); } catch { /* ignore */ } rmSync(root, { recursive: true, force: true }); });

  it('changedPaths sees untracked, modified and nested files, and nothing else', () => {
    mkdirSync(path.join(wt, 'design', 'gdd'), { recursive: true });
    writeFileSync(path.join(wt, 'design', 'gdd', 'combat.md'), 'x');
    writeFileSync(path.join(wt, 'README.md'), '# changed\n');
    expect(changedPaths(wt, 'main')).toEqual(['README.md', 'design/gdd/combat.md']);
  });

  it('the gate holds an L2 change for the CTO and the main branch stays untouched', () => {
    const paths = changedPaths(wt, 'main');
    const d = decideMerge({ rules, changedPaths: paths, labels: ['feature'], qa: 'pass', crossReview: 'approved' });
    expect(d.action).toBe('wait_cto');
    expect(existsSync(path.join(repo, 'design'))).toBe(false);
    expect(git(repo, 'log', '--oneline', 'main')).toMatch(/init/);
  });

  it('after approval the task commits and merges into main with a merge commit', () => {
    commitAll(wt, 'task one');
    const res = mergeBranch(repo, 'main', 'task/one', 'merge task one');
    expect(res.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(path.join(repo, 'design', 'gdd', 'combat.md'))).toBe(true);
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3); // two parents = merge commit
  });

  it('refuses to merge when the main checkout is dirty, and on the wrong branch', () => {
    writeFileSync(path.join(repo, 'stray.txt'), 'local edit');
    git(repo, 'branch', 'task/two', 'main');
    expect(() => mergeBranch(repo, 'main', 'task/two', 'm')).toThrow(/uncommitted/);
    rmSync(path.join(repo, 'stray.txt'));
    git(repo, 'checkout', '-q', '-b', 'other');
    expect(() => mergeBranch(repo, 'main', 'task/two', 'm')).toThrow(/expected "main"/);
    git(repo, 'checkout', '-q', 'main');
  });

  it('a conflicting merge is aborted and leaves the repo clean', () => {
    const wt2 = path.join(root, 'wt2');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/three', wt2, 'main');
    writeFileSync(path.join(wt2, 'README.md'), 'branch version\n');
    commitAll(wt2, 'branch edit');
    writeFileSync(path.join(repo, 'README.md'), 'main version\n');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qam', 'main edit');
    expect(() => mergeBranch(repo, 'main', 'task/three', 'm')).toThrow(/conflict/);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    git(repo, 'worktree', 'remove', '--force', wt2);
  });
});

describe('forbidden files and runtime artifacts', () => {
  it('secret-like files block the merge at every level, even with CTO approval', () => {
    for (const p of ['.env', 'cfg/.env.local', 'keys/server.key', 'a/b/secrets/token.txt', 'deploy/id_rsa']) {
      const d = decideMerge(base({ changedPaths: ['src/a.ts', p], ctoApproved: true }));
      expect(d.action, p).toBe('blocked');
      expect(d.blockers.join()).toMatch(/forbidden file/);
    }
  });
  it('ordinary files that merely look similar are fine', () => {
    expect(decideMerge(base({ changedPaths: ['src/environment.ts', 'src/keyboard.ts'] })).action).toBe('merge');
  });
});

describe('runtime artifacts never enter the change', () => {
  it('are ignored by changedPaths and left out of the commit', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'aistudio-rt-'));
    const g = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
    g('init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'README.md'), 'x');
    g('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '-m', 'i');
    mkdirSync(path.join(root, '.claude'));
    writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{}');
    mkdirSync(path.join(root, '.paperclip'));
    writeFileSync(path.join(root, '.paperclip', 'x.json'), '{}');
    writeFileSync(path.join(root, 'real.txt'), 'y');
    expect(changedPaths(root, 'main')).toEqual(['real.txt']);
    commitAll(root, 'task');
    expect(g('show', '--name-only', '--format=', 'HEAD')).toBe('real.txt');
    rmSync(root, { recursive: true, force: true });
  });
});

describe('secret findings', () => {
  it('any possible secret blocks the merge at every level, even with CTO approval', () => {
    const d = decideMerge(base({ secretFindings: 2, ctoApproved: true, changedPaths: ['design/gdd/a.md'] }));
    expect(d.action).toBe('blocked');
    expect(d.blockers.join()).toMatch(/2 possible secret/);
    expect(decideMerge(base({ secretFindings: 0 })).action).toBe('merge');
  });
});
