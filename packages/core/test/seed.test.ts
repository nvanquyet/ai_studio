import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { configDrift, creationOrder, loadConfig, planSeed, projectSchema, seedCompany, type PaperclipApi, type ProjectConfig } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { studio, accounts: shipped } = loadConfig(path.resolve(here, '../../../config'), (d) => readdirSync(d));
// the shipped registry has no second Claude login and no API key (the user adds them): the tests bring their own
const accounts = { ...shipped, accounts: { ...shipped.accounts,
  'claude-a1': { provider: 'claude', kind: 'subscription', label: 'second login', home: 'C:\\Users\\QuyetNV\\.ai-studio\\accounts\\claude-a1', models: [] },
  'claude-api-demo': { provider: 'claude', kind: 'api_key', label: 'key', secretRef: 'DEMO_ANTHROPIC_KEY', models: [] } } } as typeof shipped;
const guard = { allowedRoots: ['C:\\Users\\QuyetNV\\WorkSpace\\Personal\\projects'], deniedPaths: ['C:\\Users\\QuyetNV\\WorkSpace\\002_Gem_Dig'] };
const mkProject = (over: Record<string, unknown> = {}): ProjectConfig =>
  projectSchema.parse({ version: 1, id: 'game-a', name: 'A', repo: 'C:\\Users\\QuyetNV\\WorkSpace\\Personal\\projects\\game-a', engine: 'web', profile: 'lean', test: { command: 'npm test' }, ...over });
const none = { agentNames: new Set<string>(), secrets: new Map<string, string>() };

describe('planSeed', () => {
  it('lean profile creates one agent per role with unique names', () => {
    const plan = planSeed(studio, accounts, mkProject(), none, guard);
    expect(plan.problems).toEqual([]);
    expect(plan.agents).toHaveLength(23);
    expect(new Set(plan.agents.map((a) => a.name)).size).toBe(23);
  });

  it('refuses a repo outside the allowed root, and refuses the Gem Dig reference project', () => {
    const outside = planSeed(studio, accounts, mkProject({ repo: 'C:\\Users\\QuyetNV\\Desktop\\x' }), none, guard);
    expect(outside.agents).toHaveLength(0);
    expect(outside.problems[0]).toMatch(/not below an allowed root/);
    const gem = planSeed(studio, accounts, mkProject({ repo: 'C:\\Users\\QuyetNV\\WorkSpace\\002_Gem_Dig\\Unity_Project_GemDig' }), none, guard);
    expect(gem.agents).toHaveLength(0);
    expect(gem.problems[0]).toMatch(/denied path/);
  });

  it('a read-only (watched) project gets no agents, wherever it is', () => {
    const watched = planSeed(studio, accounts, mkProject({ access: 'read-only' }), none, guard);
    expect(watched.agents).toHaveLength(0);
    expect(watched.problems[0]).toMatch(/read-only project/);
  });

  it('every agent cwd is the project repo and role is a valid Paperclip role', () => {
    const plan = planSeed(studio, accounts, mkProject(), none, guard);
    const roles = new Set(['ceo', 'cto', 'cmo', 'cfo', 'security', 'engineer', 'designer', 'pm', 'qa', 'devops', 'researcher', 'general']);
    for (const a of plan.agents) {
      expect(a.create.adapterConfig.cwd).toBe('C:\\Users\\QuyetNV\\WorkSpace\\Personal\\projects\\game-a');
      expect(roles.has(a.create.role)).toBe(true);
    }
  });

  it('is idempotent: existing names are marked, not duplicated', () => {
    const first = planSeed(studio, accounts, mkProject(), none, guard);
    const second = planSeed(studio, accounts, mkProject(), { ...none, agentNames: new Set(first.agents.map((a) => a.name)) }, guard);
    expect(second.agents.every((a) => a.exists)).toBe(true);
  });

  it('every agent is named per project and records which account it uses (never a key)', () => {
    const plan = planSeed(studio, accounts, mkProject(), none, guard);
    for (const a of plan.agents) {
      expect(a.name).toMatch(/ \[game-a\]$/);
      const m = (a.create.metadata as any).studio;
      expect(m.project).toBe('game-a');
      // every agent logs in as a subscription account, except the Antigravity reviewer: it uses the agy login of this PC (kind none)
      expect(m.account).toMatchObject({ id: expect.any(String), kind: a.department === 'cross-review' ? 'none' : 'subscription', source: 'default' });
    }
    expect(JSON.stringify(plan)).not.toMatch(/sk-/);
  });

  it('dedicated subscription accounts point the CLI at their own login directory and blank the API key variable', () => {
    const plan = planSeed(studio, accounts, mkProject(), none, guard);
    const claude = plan.agents.find((a) => a.department === 'qa')!;
    expect(claude.create.adapterConfig.env).toEqual({ CLAUDE_CONFIG_DIR: path.resolve(here, '../../../data/accounts/claude-main'), ANTHROPIC_API_KEY: '' });
    const codex = plan.agents.find((a) => a.department === 'engineering')!;
    expect(codex.create.adapterConfig.env).toMatchObject({ CODEX_HOME: expect.stringMatching(/data.accounts.codex-main$/) });
  });

  it('a project can switch one provider to another account while the other provider stays', () => {
    const plan = planSeed(studio, accounts, mkProject({ accounts: { claude: 'claude-a1' } }), none, guard);
    const qa = plan.agents.find((a) => a.department === 'qa')!;
    const eng = plan.agents.find((a) => a.department === 'engineering')!;
    expect((qa.create.adapterConfig.env as any).CLAUDE_CONFIG_DIR).toMatch(/claude-a1$/);
    expect((qa.create.metadata as any).studio.account).toMatchObject({ id: 'claude-a1', source: 'provider' });
    expect((eng.create.adapterConfig.env as any).CODEX_HOME).toMatch(/codex-main$/);
  });

  it('an api_key account needs its secret to exist; the env holds only a secret reference', () => {
    const proj = mkProject({ accounts: { 'claude:claude-haiku-5-5': 'claude-api-demo' } });
    const missing = planSeed(studio, accounts, proj, none, guard);
    expect(missing.problems.join('\n')).toMatch(/secret "DEMO_ANTHROPIC_KEY" does not exist/);
    expect(missing.agents.some((a) => a.department === 'qa')).toBe(false); // qa uses haiku
    const ok = planSeed(studio, accounts, proj, { ...none, secrets: new Map([['DEMO_ANTHROPIC_KEY', 'sec-1']]) }, guard);
    const qa = ok.agents.find((a) => a.department === 'qa')!;
    expect(qa.create.adapterConfig.env).toEqual({ ANTHROPIC_API_KEY: { type: 'secret_ref', secretId: 'sec-1', version: 'latest' } });
    expect((qa.create.metadata as any).studio.account).toMatchObject({ id: 'claude-api-demo', kind: 'api_key', source: 'provider-model' });
    // other Claude departments (opus/sonnet) are untouched by a haiku-only override
    const pmo = ok.agents.find((a) => a.department === 'pmo')!;
    expect((pmo.create.adapterConfig.env as any).CLAUDE_CONFIG_DIR).toMatch(/claude-main$/);
  });


  it('department leads report to the producer; PMO reports to chief of staff when present', () => {
    const lean = planSeed(studio, accounts, mkProject(), none, guard);
    const eng = lean.agents.find((a) => a.key === 'engineering/technical-director')!;
    expect(eng.reportsToKey).toBe('pmo/producer');
    expect(lean.agents.find((a) => a.key === 'pmo/producer')!.reportsToKey).toBeNull();
    const std = planSeed(studio, accounts, mkProject({ profile: 'standard' }), none, guard);
    expect(std.agents.find((a) => a.key === 'pmo/producer')!.reportsToKey).toBe('chief-of-staff/chief-of-staff');
    expect(std.agents.find((a) => a.key === 'engineering/gameplay-programmer')!.reportsToKey).toBe('engineering/lead-programmer');
  });

  it('monthly budget is split across the roles of a department (in cents)', () => {
    const plan = planSeed(studio, accounts, mkProject(), none, guard);
    const eng = plan.agents.filter((a) => a.department === 'engineering');
    expect(eng.reduce((s, a) => s + a.create.budgetMonthlyCents, 0)).toBeGreaterThanOrEqual(12000 - eng.length);
    expect(eng.reduce((s, a) => s + a.create.budgetMonthlyCents, 0)).toBeLessThanOrEqual(12000);
  });
});

describe('creationOrder', () => {
  it('puts every boss before the people who report to them', () => {
    const plan = planSeed(studio, accounts, mkProject({ profile: 'full' }), none, guard);
    const order = creationOrder([...plan.agents].reverse());
    const pos = new Map(order.map((a, i) => [a.key, i]));
    for (const a of order) if (a.reportsToKey) expect(pos.get(a.reportsToKey)!).toBeLessThan(pos.get(a.key)!);
  });

  it('detects a reporting cycle', () => {
    const [a, b] = planSeed(studio, accounts, mkProject(), none, guard).agents.slice(0, 2) as [any, any];
    expect(() => creationOrder([{ ...a, reportsToKey: b.key }, { ...b, reportsToKey: a.key }])).toThrow(/cycle/);
  });
});

describe('seedCompany against a fake Paperclip', () => {
  function fake() {
    const calls: string[] = [];
    const agents: any[] = [];
    let n = 0;
    const api: PaperclipApi = {
      async request(method, route, body: any) {
        calls.push(`${method} ${route}`);
        if (method === 'GET' && route === '/companies') return [];
        if (method === 'POST' && route === '/companies') return { id: 'c1', name: body.name };
        if (method === 'GET' && route.endsWith('/secrets')) return [];
        if (method === 'GET' && route.endsWith('/agents')) return agents.map((a) => ({ ...a, lifecycleState: 'ready' }));
        if (method === 'POST' && route.endsWith('/agents')) { const a = { id: 'a' + ++n, name: body.name, reportsTo: body.reportsTo, adapterConfig: body.adapterConfig, metadata: body.metadata }; agents.push(a); return a; }
        if (method === 'PATCH' && route.startsWith('/agents/')) { const a = agents.find((x) => x.id === route.split('/')[2])!; a.adapterConfig = body.adapterConfig; if (body.metadata) a.metadata = body.metadata; if (body.name) a.name = body.name; return a; }
        throw new Error('unexpected ' + method + ' ' + route);
      },
    } as PaperclipApi;
    return { api, calls, agents };
  }

  it('dry run writes nothing', async () => {
    const f = fake();
    const r = await seedCompany(f.api, studio, accounts, mkProject(), guard, { dryRun: true });
    expect(f.calls.every((c) => c.startsWith('GET'))).toBe(true);
    expect(r.created).toEqual([]);
    expect(r.plan.agents.length).toBe(23);
  });

  it('creates 23 agents once, wires reportsTo to real ids, and a second run creates none', async () => {
    const f = fake();
    const sleep = async () => {};
    const r1 = await seedCompany(f.api, studio, accounts, mkProject(), guard, { sleep });
    expect(r1.created).toHaveLength(23);
    const producer = f.agents.find((a) => a.name.includes('Producer'))!;
    const tech = f.agents.find((a) => a.name.includes('Technical Director'))!;
    expect(tech.reportsTo).toBe(producer.id);
    expect(r1.notReady).toEqual([]);

    // second run sees the agents (and the company) that now exist
    const api2: PaperclipApi = { async request(m, route, b) { if (m === 'GET' && route === '/companies') return [{ id: 'c1', name: studio.company.name }]; return f.api.request(m, route, b); } } as PaperclipApi;
    const r2 = await seedCompany(api2, studio, accounts, mkProject(), guard, { sleep });
    expect(r2.created).toEqual([]);
    expect(r2.skippedExisting).toHaveLength(23);
  });

  it('updates drifted managed keys but preserves keys Paperclip added', async () => {
    const f = fake();
    const sleep = async () => {};
    await seedCompany(f.api, studio, accounts, mkProject(), guard, { sleep });
    const eng = f.agents.find((a) => a.name === 'Engineering / Lead Programmer [game-a]')!;
    // someone changed the model by hand and Paperclip had added an instructions path
    eng.adapterConfig = { ...eng.adapterConfig, model: 'gpt-6.1-terra', instructionsFilePath: 'C:\\keep\\AGENTS.md' };
    const api2: PaperclipApi = { async request(m, route, b) { if (m === 'GET' && route === '/companies') return [{ id: 'c1', name: studio.company.name }]; return f.api.request(m, route, b); } } as PaperclipApi;
    const r = await seedCompany(api2, studio, accounts, mkProject(), guard, { sleep });
    expect(r.created).toEqual([]);
    expect(r.updated).toEqual([{ name: 'Engineering / Lead Programmer [game-a]', keys: ['model'] }]);
    expect(eng.adapterConfig.model).toBe('gpt-5.6-luna');
    expect(eng.adapterConfig.instructionsFilePath).toBe('C:\\keep\\AGENTS.md');
  });

  it('configDrift ignores keys we do not manage and treats missing as null', () => {
    expect(configDrift({ cwd: 'a', model: 'm' }, { cwd: 'a', model: 'm', instructionsRootPath: 'x' })).toEqual([]);
    expect(configDrift({ cwd: 'a' }, { cwd: 'a', model: 'old' })).toEqual(['model']);
    expect(configDrift({ cwd: 'a' }, undefined)).toEqual(['cwd']);
  });

  it('reports agents that never become ready, with the lifecycle error', async () => {
    const f = fake();
    const api: PaperclipApi = { async request(m, route, b) {
      const out: any = await f.api.request(m, route, b);
      if (m === 'GET' && route.endsWith('/agents')) return out.map((a: any, i: number) => i === 0 ? { ...a, lifecycleState: 'verifying', lifecycleError: 'command not found' } : a);
      return out;
    } } as PaperclipApi;
    const r = await seedCompany(api, studio, accounts, mkProject(), guard, { sleep: async () => {}, readyTimeoutMs: 1, pollMs: 0 });
    expect(r.notReady).toHaveLength(1);
    expect(r.notReady[0]!.error).toBe('command not found');
  });

  it('changing a project account updates the agents env and metadata in place, without creating agents', async () => {
    const f = fake();
    const sleep = async () => {};
    await seedCompany(f.api, studio, accounts, mkProject(), guard, { sleep });
    const api2: PaperclipApi = { async request(m, route, b) { if (m === 'GET' && route === '/companies') return [{ id: 'c1', name: studio.company.name }]; return f.api.request(m, route, b); } } as PaperclipApi;
    const r = await seedCompany(api2, studio, accounts, mkProject({ accounts: { claude: 'claude-a1' } }), guard, { sleep });
    expect(r.created).toEqual([]);
    const claudeAgents = f.agents.filter((a) => a.metadata.studio.provider === 'claude');
    expect(claudeAgents.length).toBeGreaterThan(0);
    for (const a of claudeAgents) {
      expect(a.adapterConfig.env.CLAUDE_CONFIG_DIR).toMatch(/claude-a1$/);
      expect(a.metadata.studio.account.id).toBe('claude-a1');
    }
    // codex agents did not change
    for (const a of f.agents.filter((x) => x.metadata.studio.provider === 'openai')) expect(a.adapterConfig.env.CODEX_HOME).toMatch(/codex-main$/);
    expect(r.updated.length).toBe(claudeAgents.length);
  });

  it('two projects get separate agent sets with their own accounts', async () => {
    const f = fake();
    const sleep = async () => {};
    await seedCompany(f.api, studio, accounts, mkProject(), guard, { sleep });
    const api2: PaperclipApi = { async request(m, route, b) { if (m === 'GET' && route === '/companies') return [{ id: 'c1', name: studio.company.name }]; return f.api.request(m, route, b); } } as PaperclipApi;
    const x = mkProject({ id: 'game-x', name: 'X', repo: 'C:\\Users\\QuyetNV\\WorkSpace\\Personal\\projects\\game-x', accounts: { claude: 'claude-a1' } });
    const r = await seedCompany(api2, studio, accounts, x, guard, { sleep });
    expect(r.created).toHaveLength(23);
    expect(f.agents).toHaveLength(46);
    const qaA = f.agents.find((a) => a.name === 'Quality Assurance / QA Lead [game-a]')!;
    const qaX = f.agents.find((a) => a.name === 'Quality Assurance / QA Lead [game-x]')!;
    expect(qaA.adapterConfig.env.CLAUDE_CONFIG_DIR).toMatch(/claude-main$/);
    expect(qaX.adapterConfig.env.CLAUDE_CONFIG_DIR).toMatch(/claude-a1$/);
  });

  it('adopts an agent created before agents were per project (same repo), renaming it instead of duplicating', async () => {
    const f = fake();
    const sleep = async () => {};
    const proj = mkProject();
    f.agents.push({ id: 'old1', name: 'Quality Assurance / QA Lead', adapterConfig: { cwd: proj.repo, model: 'x' }, metadata: { studio: { department: 'qa' } } });
    const api2: PaperclipApi = { async request(m, route, b) { if (m === 'GET' && route === '/companies') return [{ id: 'c1', name: studio.company.name }]; return f.api.request(m, route, b); } } as PaperclipApi;
    const r = await seedCompany(api2, studio, accounts, proj, guard, { sleep });
    expect(r.created).toHaveLength(22);
    expect(f.agents.filter((a) => a.name.startsWith('Quality Assurance / QA Lead'))).toHaveLength(1);
    expect(f.agents.find((a) => a.id === 'old1')!.name).toBe('Quality Assurance / QA Lead [game-a]');
    // an old agent working in ANOTHER repo is not touched
    const g = fake();
    g.agents.push({ id: 'old2', name: 'Quality Assurance / QA Lead', adapterConfig: { cwd: 'C:\\somewhere\\else' }, metadata: { studio: { department: 'qa' } } });
    const api3: PaperclipApi = { async request(m, route, b) { if (m === 'GET' && route === '/companies') return [{ id: 'c1', name: studio.company.name }]; return g.api.request(m, route, b); } } as PaperclipApi;
    const r3 = await seedCompany(api3, studio, accounts, proj, guard, { sleep });
    expect(r3.created).toHaveLength(23);
    expect(g.agents.find((a) => a.id === 'old2')!.name).toBe('Quality Assurance / QA Lead');
  });
});
