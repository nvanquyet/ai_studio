import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  departmentsForProfile,
  loadConfig,
  studioSchema,
} from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const configDir = path.resolve(here, '../../../config');

const minimalDept = (over: Record<string, unknown> = {}) => ({
  id: 'qa',
  name: 'QA',
  roles: [{ id: 'tester', title: 'Tester' }],
  adapter: 'claude_local',
  account: 'claude-a',
  ...over,
});
const studio = (departments: unknown[], extra: Record<string, unknown> = {}) => ({
  version: 1,
  company: { name: 'X' },
  departments,
  ...extra,
});

describe('the real config files', () => {
  const cfg = loadConfig(configDir, (d) => readdirSync(d));

  it('loads and has all 17 departments', () => {
    expect(cfg.studio.departments).toHaveLength(17);
  });

  it('profiles are nested lean < standard < full', () => {
    const ids = (p: string) => new Set(departmentsForProfile(cfg.studio, p).map((d) => d.id));
    for (const id of ids('lean')) expect(ids('standard').has(id)).toBe(true);
    for (const id of ids('standard')) expect(ids('full').has(id)).toBe(true);
    expect(ids('full').size).toBe(17);
  });

  it('every department that other departments review exists and none reviews itself', () => {
    const all = new Set(cfg.studio.departments.map((d) => d.id));
    for (const d of cfg.studio.departments) {
      for (const r of d.reviewers) expect(all.has(r)).toBe(true);
      expect(d.reviewers).not.toContain(d.id);
    }
  });

  it('cross-review prefers a different provider for the code departments', () => {
    const byId = new Map(cfg.studio.departments.map((d) => [d.id, d]));
    const provider = (id: string) => cfg.studio.adapterProvider[byId.get(id)!.adapter];
    // engineering (codex/openai) is reviewed by qa (claude): different providers
    expect(provider('engineering')).not.toBe(provider('qa'));
  });

  it('every subscription-limited provider has a concurrency cap', () => {
    for (const d of cfg.studio.departments) {
      const p = cfg.studio.adapterProvider[d.adapter];
      expect(p, `adapter ${d.adapter} has no provider mapping`).toBeDefined();
      expect(cfg.studio.providers[p!]).toBeDefined();
    }
  });
});

describe('studio schema rules', () => {
  it('a department must name a default account, and the old auth/secretRef keys are gone', () => {
    expect(studioSchema.safeParse(studio([minimalDept({ account: undefined })])).success).toBe(false);
    expect(studioSchema.safeParse(studio([minimalDept({ account: 'Bad Id' })])).success).toBe(false);
    const parsed = studioSchema.parse(studio([minimalDept({ auth: 'api_key', secretRef: 'K' })]));
    expect(parsed.departments[0]).not.toHaveProperty('auth');
    expect(parsed.departments[0]).not.toHaveProperty('secretRef');
  });

  it('rejects duplicate department ids and unknown reviewers', () => {
    expect(studioSchema.safeParse(studio([minimalDept(), minimalDept()])).success).toBe(false);
    expect(studioSchema.safeParse(studio([minimalDept({ reviewers: ['ghost'] })])).success).toBe(false);
  });

  it('rejects self-review and duplicate role ids', () => {
    expect(studioSchema.safeParse(studio([minimalDept({ reviewers: ['qa'] })])).success).toBe(false);
    const dupRoles = [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }];
    expect(studioSchema.safeParse(studio([minimalDept({ roles: dupRoles })])).success).toBe(false);
  });

  it('rejects a profile naming an unknown department', () => {
    expect(studioSchema.safeParse(studio([minimalDept()], { profiles: { lean: ['nope'] } })).success).toBe(false);
  });

  it('rejects an unknown adapter and a non kebab-case id', () => {
    expect(studioSchema.safeParse(studio([minimalDept({ adapter: 'magic' })])).success).toBe(false);
    expect(studioSchema.safeParse(studio([minimalDept({ id: 'Bad Id' })])).success).toBe(false);
  });

  it('departmentsForProfile throws on an unknown profile', () => {
    const cfg = studioSchema.parse(studio([minimalDept()], { profiles: { lean: ['qa'] } }));
    expect(() => departmentsForProfile(cfg, 'huge')).toThrow(/unknown profile/);
  });
});
