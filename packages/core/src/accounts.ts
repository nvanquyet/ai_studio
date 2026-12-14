import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { AdapterType, DepartmentConfig, ProjectConfig, StudioConfig } from './config.js';

/**
 * Accounts: who an agent logs in as. There are exactly two modes:
 *
 *  - subscription ("account"): you sign in once and the CLI saves the session in a directory (`home`). The CLI is pointed at it
 *    with an environment variable. The directory can be a new one, or the one the CLI already uses on this PC (then it is simply
 *    that account's session). There is no separate "local" kind: a saved session is an account.
 *  - api_key: a Paperclip secret name (`secretRef`). The key itself is never in config.
 *  - none: tools that need no model account (scripts, Blender headless).
 */
export const ACCOUNT_KINDS = ['subscription', 'api_key', 'none'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

const idSchema = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, 'account id: kebab-case, 2-40 chars');

export const accountSchema = z.object({
  /** provider key from studio.yaml (claude, openai, google, nous, local) */
  provider: z.string().min(1),
  kind: z.enum(ACCOUNT_KINDS),
  /** Human description shown in the account list: who or what this login is. */
  label: z.string().min(3),
  /** subscription: absolute directory where this account's saved session lives. */
  home: z.string().optional(),
  /** api_key: name of the Paperclip secret that holds the key. */
  secretRef: z.string().min(1).optional(),
  /** Optional allow-list of models this account may be used with (empty = any). */
  models: z.array(z.string().min(1)).default([]),
  /** Soft limits you set; the usage page shows progress against them (a subscription's real quota is only known to its provider). */
  limits: z.object({ monthlyBudgetUsd: z.number().positive().optional(), monthlyTokens: z.number().int().positive().optional(), runsPerDay: z.number().int().positive().optional(), maxParallel: z.number().int().positive().optional() }).optional(),
}).superRefine((a, ctx) => {
  const bad = (m: string, p: string) => ctx.addIssue({ code: 'custom', path: [p], message: m });
  if (a.kind === 'subscription') {
    if (!a.home) bad('an account needs `home` (the directory that holds its saved session)', 'home');
    if (a.home && !path.isAbsolute(a.home) && !path.win32.isAbsolute(a.home)) bad('home must be an absolute path', 'home');
    if (a.secretRef) bad('secretRef is only for kind api_key', 'secretRef');
  }
  if (a.kind === 'api_key') {
    if (!a.secretRef) bad('api_key needs secretRef (the Paperclip secret name)', 'secretRef');
    if (a.home) bad('home is only for kind subscription', 'home');
  }
  if (a.kind === 'none' && (a.home || a.secretRef)) bad('kind none takes no home or secretRef', 'kind');
});
export type Account = z.infer<typeof accountSchema>;

export const accountsSchema = z.object({
  version: z.literal(1),
  accounts: z.record(idSchema, accountSchema),
});
export type AccountsConfig = z.infer<typeof accountsSchema>;

/** Environment variable each CLI reads its login directory from. `verified` = confirmed by running it on this machine. */
export const HOME_ENV: Partial<Record<AdapterType, { env: string; verified: boolean }>> = {
  claude_local: { env: 'CLAUDE_CONFIG_DIR', verified: true },
  codex_local: { env: 'CODEX_HOME', verified: false },
  gemini_local: { env: 'GEMINI_CLI_HOME', verified: false },
  hermes_local: { env: 'HERMES_HOME', verified: false },
};

/** Environment variable each adapter reads its API key from. */
export const API_KEY_ENV: Record<AdapterType, string | null> = {
  claude_local: 'ANTHROPIC_API_KEY',
  codex_local: 'OPENAI_API_KEY',
  gemini_local: 'GEMINI_API_KEY',
  hermes_local: null,
  opencode_local: null,
  process: null,
  http: null,
};

/** The directory each provider's CLI keeps its saved session in by default; offered when adding "the session already saved on this PC". */
export function defaultSessionDir(provider: string, homeDir: string): string | null {
  const d = ({ claude: '.claude', openai: '.codex', google: '.gemini', nous: '.hermes' } as Record<string, string>)[provider];
  return d ? path.win32.join(homeDir, d) : null;
}

/** True when the account's session folder is the one its CLI uses by default: then no environment variable is needed, the CLI simply finds it. */
export function isDefaultSession(account: Account, homeDir: string = os.homedir()): boolean {
  const d = account.home ? defaultSessionDir(account.provider, homeDir) : null;
  const norm = (p: string) => path.win32.normalize(p).toLowerCase().replace(/[\\/]+$/, '');
  return !!d && !!account.home && norm(d) === norm(account.home);
}

export type AccountSource = 'department' | 'provider' | 'provider-model' | 'default';
export interface ResolvedAccount { id: string; account: Account; source: AccountSource; override: string | null }

const providerOf = (studio: StudioConfig, d: DepartmentConfig): string | null => studio.adapterProvider[d.adapter] ?? null;

/**
 * Which account a department uses in a project. Most specific wins:
 *   1. project.accounts[<department id>]
 *   2. project.accounts["<provider>:<model>"]
 *   3. project.accounts["<provider>"]
 *   4. the department's own default account
 * Returns null when the account id does not exist (validateAccounts reports that).
 */
export function resolveAccount(studio: StudioConfig, cfg: AccountsConfig, project: ProjectConfig, dept: DepartmentConfig): ResolvedAccount | null {
  const provider = providerOf(studio, dept);
  const tries: { key: string | null; source: AccountSource }[] = [
    { key: dept.id, source: 'department' },
    { key: provider && dept.model ? `${provider}:${dept.model}` : null, source: 'provider-model' },
    { key: provider, source: 'provider' },
  ];
  for (const t of tries) {
    const id = t.key ? project.accounts[t.key] : undefined;
    if (id) { const account = cfg.accounts[id]; return account ? { id, account, source: t.source, override: t.key } : null; }
  }
  const account = cfg.accounts[dept.account];
  return account ? { id: dept.account, account, source: 'default', override: null } : null;
}

export interface AccountIssue { where: string; message: string }

/**
 * Every rule that needs more than one file. Returns all problems.
 */
export function validateAccounts(studio: StudioConfig, cfg: AccountsConfig, projects: readonly ProjectConfig[], _homeDir?: string): AccountIssue[] {
  const issues: AccountIssue[] = [];
  const add = (where: string, message: string) => issues.push({ where, message });
  const norm = (p: string) => path.win32.normalize(p).toLowerCase().replace(/[\\/]+$/, '');

  const homes = new Map<string, string>();
  for (const [id, a] of Object.entries(cfg.accounts)) {
    if (!(a.provider in studio.providers)) add(`accounts.${id}`, `unknown provider "${a.provider}"`);
    if (a.home) {
      const h = norm(a.home);
      if (isDefaultSession(a, _homeDir)) add(`accounts.${id}`, `home is the CLI's own default folder; give every account its own folder (ai-studio/data/accounts/${id}) so several accounts can coexist`);
      const other = homes.get(h);
      if (other) add(`accounts.${id}`, `home is also used by account "${other}": two accounts must not share one login`);
      homes.set(h, id);
    }
  }

  const depts = new Map(studio.departments.map((d) => [d.id, d]));
  for (const d of studio.departments) {
    const prov = providerOf(studio, d);
    const a = cfg.accounts[d.account];
    if (!a) { add(`departments.${d.id}`, `default account "${d.account}" does not exist in accounts.yaml`); continue; }
    if (prov && a.provider !== prov) add(`departments.${d.id}`, `account "${d.account}" is for provider "${a.provider}" but adapter ${d.adapter} is provider "${prov}"`);
  }

  for (const p of projects) {
    for (const [key, id] of Object.entries(p.accounts)) {
      const where = `project ${p.id}.accounts.${key}`;
      const [provPart] = key.split(':');
      const known = depts.has(key) || key in studio.providers || (key.includes(':') && provPart! in studio.providers);
      if (!known) add(where, `"${key}" is neither a department id, a provider, nor provider:model`);
      const a = cfg.accounts[id];
      if (!a) { add(where, `account "${id}" does not exist in accounts.yaml`); continue; }
      const wantProv = depts.has(key) ? providerOf(studio, depts.get(key)!) : provPart;
      if (wantProv && a.provider !== wantProv) add(where, `account "${id}" is for provider "${a.provider}", not "${wantProv}"`);
    }
    const inProfile = studio.profiles[p.profile] ?? [];
    for (const d of studio.departments.filter((x) => inProfile.includes(x.id))) {
      const r = resolveAccount(studio, cfg, p, d);
      if (!r) continue; // reported above
      const where = `project ${p.id}, department ${d.id}`;
      if (r.account.models.length > 0 && d.model && !r.account.models.includes(d.model)) add(where, `account "${r.id}" is not allowed for model ${d.model}`);
      if (r.account.kind === 'subscription' && !HOME_ENV[d.adapter]) add(where, `adapter ${d.adapter} cannot use a saved session directory; use an API key account`);
      if (r.account.kind === 'api_key' && !API_KEY_ENV[d.adapter]) add(where, `adapter ${d.adapter} has no known API-key variable`);
      if (r.account.kind === 'none' && d.adapter !== 'process' && d.adapter !== 'http' && d.adapter !== 'opencode_local') add(where, `adapter ${d.adapter} needs a model account, not kind none`);
    }
  }
  return issues;
}

export interface AccountEnvResult {
  /** value for adapterConfig.env: strings for plain values, secret_ref objects for keys */
  env: Record<string, unknown>;
  /** why no environment could be built (missing secret etc.) */
  problem?: string;
}

/**
 * Environment that makes an agent use exactly this account.
 *  - subscription: login-directory variable pointing at the account's home (its saved session);
 *  - api_key: the key variable as a Paperclip secret reference (never the value);
 *  - none: nothing is set.
 * For a subscription account, the API key variable of the same adapter is blanked so a stray key in the host environment
 * can never silently turn a subscription agent into an API-billed one.
 */
export function accountEnv(adapter: AdapterType, account: Account, secrets: ReadonlyMap<string, string>): AccountEnvResult {
  if (account.kind === 'none') return { env: {} };
  if (account.kind === 'subscription') {
    const h = HOME_ENV[adapter];
    if (!h) return { env: {}, problem: `adapter ${adapter} cannot use a saved session directory` };
    const env: Record<string, unknown> = isDefaultSession(account) ? {} : { [h.env]: account.home };
    const keyVar = API_KEY_ENV[adapter];
    if (keyVar) env[keyVar] = '';
    return { env };
  }
  const keyVar = API_KEY_ENV[adapter];
  if (!keyVar) return { env: {}, problem: `adapter ${adapter} has no known API-key variable` };
  const id = account.secretRef ? secrets.get(account.secretRef) : undefined;
  if (!id) return { env: {}, problem: `secret "${account.secretRef}" does not exist in Paperclip yet (create it, then re-run seed)` };
  return { env: { [keyVar]: { type: 'secret_ref', secretId: id, version: 'latest' } } };
}
