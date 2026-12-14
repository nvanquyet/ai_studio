import { describe, expect, it } from 'vitest';
import { accountEnv, accountSchema, accountsSchema, defaultSessionDir, projectSchema, resolveAccount, studioSchema, validateAccounts } from '../src/index.js';

const HOME = 'C:\\Users\\Tester';
const studio = studioSchema.parse({
  version: 1, company: { name: 'T' },
  providers: { claude: { maxConcurrent: 3 }, openai: { maxConcurrent: 2 }, local: { maxConcurrent: 4 } },
  adapterProvider: { claude_local: 'claude', codex_local: 'openai', process: 'local' },
  departments: [
    { id: 'qa', name: 'QA', adapter: 'claude_local', model: 'claude-haiku-5-5', account: 'claude-a', roles: [{ id: 'qa', title: 'QA' }] },
    { id: 'pmo', name: 'PMO', adapter: 'claude_local', model: 'claude-opus-5-5', account: 'claude-a', roles: [{ id: 'pm', title: 'PM' }] },
    { id: 'engineering', name: 'Eng', adapter: 'codex_local', model: 'gpt-5.6-luna', account: 'codex-b', roles: [{ id: 'lead', title: 'L' }] },
    { id: 'tools', name: 'Tools', adapter: 'process', account: 'local-tools', roles: [{ id: 'runner', title: 'R' }] },
  ],
  profiles: { lean: ['qa', 'pmo', 'engineering', 'tools'] },
});
const acc = (over: Record<string, unknown> = {}) => accountsSchema.parse({
  version: 1,
  accounts: {
    'claude-a': { provider: 'claude', kind: 'subscription', label: 'Claude A', home: 'C:\\acc\\claude-a' },
    'claude-a1': { provider: 'claude', kind: 'subscription', label: 'Claude A1', home: 'C:\\acc\\claude-a1' },
    'codex-b': { provider: 'openai', kind: 'subscription', label: 'Codex B', home: 'C:\\acc\\codex-b' },
    'claude-key': { provider: 'claude', kind: 'api_key', label: 'Claude key', secretRef: 'CLAUDE_KEY_X' },
    'local-tools': { provider: 'local', kind: 'none', label: 'No account' },
    ...over,
  },
});
const proj = (over: Record<string, unknown> = {}) => projectSchema.parse({ version: 1, id: 'proj-x', name: 'X', repo: 'C:\\p\\x', engine: 'web', profile: 'lean', test: { command: 't' }, ...over });
const issues = (a = acc(), p = proj()) => validateAccounts(studio, a, [p], HOME).map((i) => `${i.where}: ${i.message}`);

describe('account schema', () => {
  const ok = (a: unknown) => accountSchema.safeParse(a).success;
  it('an account needs its session folder (absolute); an API key takes none', () => {
    expect(ok({ provider: 'claude', kind: 'subscription', label: 'abc' })).toBe(false);
    expect(ok({ provider: 'claude', kind: 'subscription', label: 'abc', home: 'C:\\a' })).toBe(true);
    expect(ok({ provider: 'claude', kind: 'api_key', label: 'abc', secretRef: 'K_KEY', home: 'C:\\a' })).toBe(false);
    expect(ok({ provider: 'claude', kind: 'subscription', label: 'abc', home: 'relative/dir' })).toBe(false);
  });
  it('api_key needs a secretRef and no login settings; secretRef is only for api_key', () => {
    expect(ok({ provider: 'claude', kind: 'api_key', label: 'abc' })).toBe(false);
    expect(ok({ provider: 'claude', kind: 'api_key', label: 'abc', secretRef: 'K' })).toBe(true);
    expect(ok({ provider: 'claude', kind: 'api_key', label: 'abc', secretRef: 'K', home: 'C:\\a' })).toBe(false);
    expect(ok({ provider: 'claude', kind: 'subscription', label: 'abc', home: 'C:\\a', secretRef: 'K' })).toBe(false);
    expect(ok({ provider: 'local', kind: 'none', label: 'abc', secretRef: 'K' })).toBe(false);
  });
});

describe('validateAccounts', () => {
  it('a consistent setup has no issues', () => {
    expect(issues()).toEqual([]);
  });
  it('the CLI default folder is rejected: every account needs its own folder', () => {
    expect(defaultSessionDir('claude', 'C:\\Users\\Tester')).toBe('C:\\Users\\Tester\\.claude');
    expect(defaultSessionDir('openai', 'C:\\Users\\Tester')).toBe('C:\\Users\\Tester\\.codex');
    expect(defaultSessionDir('local', 'C:\\Users\\Tester')).toBeNull();
    const ok2 = acc({ 'claude-a': { provider: 'claude', kind: 'subscription', label: 'Claude A', home: 'C:\\Users\\Tester\\.claude' } });
    expect(issues(ok2).join(' ')).toMatch(/own folder/);
  });
  it('rejects two accounts that share one login directory', () => {
    const bad = acc({ 'claude-a1': { provider: 'claude', kind: 'subscription', label: 'Claude A1', home: 'c:\\ACC\\claude-a\\' } });
    expect(issues(bad).join('\n')).toMatch(/must not share one login/);
  });
  it('rejects a department default account of the wrong provider or a missing one', () => {
    const wrong = acc({ 'claude-a': { provider: 'openai', kind: 'subscription', label: 'Wrong', home: 'C:\\acc\\w' } });
    expect(issues(wrong).join('\n')).toMatch(/is for provider "openai" but adapter claude_local is provider "claude"/);
    const { 'codex-b': _gone, ...rest } = acc().accounts;
    expect(issues({ version: 1, accounts: rest }).join('\n')).toMatch(/default account "codex-b" does not exist/);
  });
  it('checks project override keys and providers', () => {
    expect(issues(acc(), proj({ accounts: { nonsense: 'claude-a1' } })).join('\n')).toMatch(/neither a department id/);
    expect(issues(acc(), proj({ accounts: { claude: 'ghost' } })).join('\n')).toMatch(/account "ghost" does not exist/);
    expect(issues(acc(), proj({ accounts: { claude: 'codex-b' } })).join('\n')).toMatch(/is for provider "openai", not "claude"/);
    expect(issues(acc(), proj({ accounts: { engineering: 'claude-a1' } })).join('\n')).toMatch(/not "openai"/);
  });
  it('honours a model allow-list on an account', () => {
    const a = acc({ 'claude-key': { provider: 'claude', kind: 'api_key', label: 'Opus only', secretRef: 'K', models: ['claude-opus-5-5'] } });
    expect(issues(a, proj({ accounts: { claude: 'claude-key' } })).join('\n')).toMatch(/not allowed for model claude-haiku-5-5/);
    expect(issues(a, proj({ accounts: { pmo: 'claude-key' } }))).toEqual([]);
  });
  it('an api_key account cannot serve an adapter with no key variable', () => {
    const a = acc({ 'key-for-tools': { provider: 'local', kind: 'api_key', label: 'Bad', secretRef: 'K' } });
    expect(issues(a, proj({ accounts: { tools: 'key-for-tools' } })).join('\n')).toMatch(/no known API-key variable/);
  });
});

describe('resolveAccount: most specific wins', () => {
  const dept = (id: string) => studio.departments.find((d) => d.id === id)!;
  const r = (p: ReturnType<typeof proj>, d: string) => resolveAccount(studio, acc(), p, dept(d));
  it('department default when nothing overrides', () => {
    expect(r(proj(), 'qa')).toMatchObject({ id: 'claude-a', source: 'default', override: null });
  });
  it('provider override applies to every department of that provider and no other', () => {
    const p = proj({ accounts: { claude: 'claude-a1' } });
    expect(r(p, 'qa')).toMatchObject({ id: 'claude-a1', source: 'provider' });
    expect(r(p, 'pmo')).toMatchObject({ id: 'claude-a1', source: 'provider' });
    expect(r(p, 'engineering')).toMatchObject({ id: 'codex-b', source: 'default' });
  });
  it('provider:model beats provider; department beats both', () => {
    const p = proj({ accounts: { claude: 'claude-a1', 'claude:claude-haiku-5-5': 'claude-key' } });
    expect(r(p, 'qa')).toMatchObject({ id: 'claude-key', source: 'provider-model' });
    expect(r(p, 'pmo')).toMatchObject({ id: 'claude-a1', source: 'provider' }); // opus: only the provider rule matches
    const p2 = proj({ accounts: { claude: 'claude-a1', 'claude:claude-haiku-5-5': 'claude-key', qa: 'claude-a' } });
    expect(r(p2, 'qa')).toMatchObject({ id: 'claude-a', source: 'department', override: 'qa' });
  });
  it('returns null for an unknown account id', () => {
    expect(r(proj({ accounts: { qa: 'ghost' } }), 'qa')).toBeNull();
  });
});

describe('accountEnv', () => {
  const a = acc().accounts;
  it('dedicated subscription: login directory variable, API key blanked', () => {
    expect(accountEnv('claude_local', a['claude-a']!, new Map())).toEqual({ env: { CLAUDE_CONFIG_DIR: 'C:\\acc\\claude-a', ANTHROPIC_API_KEY: '' } });
    expect(accountEnv('codex_local', a['codex-b']!, new Map()).env).toEqual({ CODEX_HOME: 'C:\\acc\\codex-b', OPENAI_API_KEY: '' });
  });
  it('none sets nothing', () => {
    expect(accountEnv('process', a['local-tools']!, new Map())).toEqual({ env: {} });
  });
  it('api key: only a secret reference, and a problem when the secret is missing', () => {
    expect(accountEnv('claude_local', a['claude-key']!, new Map([['CLAUDE_KEY_X', 's1']])).env).toEqual({ ANTHROPIC_API_KEY: { type: 'secret_ref', secretId: 's1', version: 'latest' } });
    expect(accountEnv('claude_local', a['claude-key']!, new Map()).problem).toMatch(/does not exist in Paperclip/);
  });
  it('an adapter that cannot isolate its login is a problem', () => {
    expect(accountEnv('process', a['claude-a']!, new Map()).problem).toMatch(/cannot use a saved session directory/);
  });
});
