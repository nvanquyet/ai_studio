import { describe, expect, it } from 'vitest';
import { approvalRulesSchema, classifyChange, type ApprovalRules } from '../src/classifier.js';

const rules: ApprovalRules = approvalRulesSchema.parse({
  version: 1,
  l2: {
    paths: ['design/gdd/**', 'art-bible/**', 'config/gameplay/**', '**/monetization/**'],
    labels: ['gameplay-change', 'art-style', 'new-skill'],
    budgetRatio: 0.8,
    securityAtLeast: 'high',
  },
  l0: { labels: ['bugfix', 'test'], paths: ['tests/**', 'src/**'] },
});

describe('classifyChange', () => {
  it('L2 when a CTO-controlled path changes', () => {
    const r = classifyChange(rules, { changedPaths: ['design/gdd/combat.md'], labels: [] });
    expect(r.level).toBe('L2');
    expect(r.reasons[0]).toMatch(/design\/gdd\/combat\.md/);
  });

  it('matches paths written with Windows separators and mixed case', () => {
    expect(classifyChange(rules, { changedPaths: ['Design\\GDD\\core-loop.md'], labels: [] }).level).toBe('L2');
  });

  it('** matches zero directories and deep nesting', () => {
    expect(classifyChange(rules, { changedPaths: ['monetization/iap.json'], labels: [] }).level).toBe('L2');
    expect(classifyChange(rules, { changedPaths: ['src/game/shop/monetization/offers.cs'], labels: [] }).level).toBe('L2');
  });

  it('L2 for a gameplay label even when the paths look harmless', () => {
    const r = classifyChange(rules, { changedPaths: ['src/a.ts'], labels: ['Gameplay-Change'] });
    expect(r.level).toBe('L2');
  });

  it('L2 at the budget threshold, L1 just below it', () => {
    expect(classifyChange(rules, { changedPaths: ['src/a.ts'], labels: [], budgetRatio: 0.8 }).level).toBe('L2');
    expect(classifyChange(rules, { changedPaths: ['src/a.ts'], labels: [], budgetRatio: 0.79 }).level).toBe('L1');
  });

  it('L2 for security high and critical, not for medium', () => {
    expect(classifyChange(rules, { changedPaths: ['src/a.ts'], labels: [], securitySeverity: 'high' }).level).toBe('L2');
    expect(classifyChange(rules, { changedPaths: ['src/a.ts'], labels: [], securitySeverity: 'critical' }).level).toBe('L2');
    expect(classifyChange(rules, { changedPaths: ['src/a.ts'], labels: [], securitySeverity: 'medium' }).level).toBe('L1');
  });

  it('collects every reason, not just the first', () => {
    const r = classifyChange(rules, {
      changedPaths: ['art-bible/palette.md'],
      labels: ['art-style'],
      budgetRatio: 0.9,
      securitySeverity: 'critical',
    });
    expect(r.level).toBe('L2');
    expect(r.reasons).toHaveLength(4);
  });

  it('L0 needs an allow-listed label AND only allow-listed paths', () => {
    expect(classifyChange(rules, { changedPaths: ['src/a.ts', 'tests/a.test.ts'], labels: ['bugfix'] }).level).toBe('L0');
    // a bugfix that also touches an asset is not L0
    expect(classifyChange(rules, { changedPaths: ['src/a.ts', 'assets/art/x.png'], labels: ['bugfix'] }).level).toBe('L1');
  });

  it('L0 label does not outrank an L2 path', () => {
    expect(classifyChange(rules, { changedPaths: ['design/gdd/x.md'], labels: ['bugfix'] }).level).toBe('L2');
  });

  it('plain feature work is L1 with no reasons', () => {
    const r = classifyChange(rules, { changedPaths: ['src/feature.ts'], labels: ['feature'] });
    expect(r).toEqual({ level: 'L1', reasons: [] });
  });

  it('an empty change with no L0 label is L1', () => {
    expect(classifyChange(rules, { changedPaths: [], labels: [] }).level).toBe('L1');
  });

  it('budgetRatio 0 disables the budget rule', () => {
    const off = approvalRulesSchema.parse({ version: 1, l2: { budgetRatio: 0 }, l0: {} });
    expect(classifyChange(off, { changedPaths: [], labels: [], budgetRatio: 5 }).level).toBe('L1');
  });

  it('empty l0.paths means no path restriction for L0 labels', () => {
    const loose = approvalRulesSchema.parse({ version: 1, l2: {}, l0: { labels: ['chore'] } });
    expect(classifyChange(loose, { changedPaths: ['anything/at/all.txt'], labels: ['chore'] }).level).toBe('L0');
  });

  it('is deterministic: same input, same output', () => {
    const input = { changedPaths: ['design/gdd/a.md'], labels: ['x'], budgetRatio: 0.5 };
    expect(classifyChange(rules, input)).toEqual(classifyChange(rules, input));
  });
});
