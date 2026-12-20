import type { PathGuardOptions } from '../pathGuard.js';
import type { ProjectConfig, StudioConfig } from '../config.js';
import type { AccountsConfig } from '../accounts.js';
import { asList, type PaperclipApi } from '../paperclip/client.js';
import { creationOrder, planSeed, type SeedPlan } from './plan.js';

interface CompanyRow { id: string; name: string }
interface AgentRow { adapterType?: string; id: string; name: string; metadata?: { studio?: unknown } | null; lifecycleState?: string; lifecycleError?: string | null; status?: string; adapterConfig?: Record<string, unknown> }

/** Keys we own in adapterConfig. Everything else (instruction paths Paperclip adds, etc.) is preserved on update. */
const MANAGED_CONFIG_KEYS = ['cwd', 'model', 'engine', 'timeoutSec', 'maxTurnsPerRun', 'env', 'args', 'command', 'effort', 'modelReasoningEffort', 'reasoningEffort'] as const;

/** The managed keys whose value differs between what we want and what the agent has. Pure. */
export function configDrift(wanted: Record<string, unknown>, actual: Record<string, unknown> | undefined): string[] {
  const have = actual ?? {};
  return MANAGED_CONFIG_KEYS.filter((k) => JSON.stringify(wanted[k] ?? null) !== JSON.stringify(have[k] ?? null));
}
interface SecretRow { id: string; name: string }

export interface SeedOptions {
  dryRun?: boolean;
  /** how long to wait for each new agent to leave the preparing/verifying states */
  readyTimeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface SeedReport {
  dryRun: boolean;
  companyId: string | null;
  plan: SeedPlan;
  created: string[];
  skippedExisting: string[];
  /** existing agents whose managed adapterConfig keys were brought back in line with config, with the keys changed */
  updated: { name: string; keys: string[] }[];
  notReady: { name: string; state: string; error: string | null }[];
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Create (or reuse) the company and its agents from config. Idempotent: agents are matched by name.
 * With dryRun no write request is sent (the company is only looked up, never created).
 */
export async function seedCompany(api: PaperclipApi, studio: StudioConfig, accounts: AccountsConfig, project: ProjectConfig, guard: PathGuardOptions, opts: SeedOptions = {}): Promise<SeedReport> {
  const log = opts.log ?? (() => {});
  const sleep = opts.sleep ?? realSleep;
  const dryRun = !!opts.dryRun;

  const companies = asList<CompanyRow>(await api.request('GET', '/companies'), 'companies');
  let company = companies.find((c) => c.name === studio.company.name) ?? null;
  if (!company && !dryRun) {
    company = await api.request<CompanyRow>('POST', '/companies', { name: studio.company.name, description: studio.company.mission });
    log(`created company ${company.name} (${company.id})`);
  }

  const existingAgents = company ? asList<AgentRow>(await api.request('GET', `/companies/${company.id}/agents`), 'agents') : [];
  const secretRows = company ? asList<SecretRow>(await api.request('GET', `/companies/${company.id}/secrets`).catch(() => []), 'secrets') : [];
  const secrets = new Map(secretRows.map((s) => [s.name, s.id]));
  const agentNames = new Set(existingAgents.map((a) => a.name));
  // First, plan against names only to learn each agent's legacy (pre per-project) name.
  const preview = planSeed(studio, accounts, project, { agentNames, secrets }, guard);
  // An agent with the old unsuffixed name that works in THIS project's repo is the same agent: adopt it (it gets renamed below).
  const rowByName = new Map(existingAgents.map((a) => [a.name, a]));
  for (const a of preview.agents) {
    if (rowByName.has(a.name)) continue;
    const legacy = existingAgents.find((r) => r.name === a.legacyName && (r.adapterConfig?.cwd as string | undefined)?.toLowerCase() === project.repo.toLowerCase());
    if (legacy) { rowByName.set(a.name, legacy); agentNames.add(a.name); }
  }
  const plan = planSeed(studio, accounts, project, { agentNames, secrets }, guard);

  const report: SeedReport = { dryRun, companyId: company?.id ?? null, plan, created: [], skippedExisting: [], updated: [], notReady: [] };
  if (dryRun || !company) return report;

  const idByKey = new Map<string, string>();
  for (const a of creationOrder(plan.agents)) {
    if (a.exists) {
      const row = rowByName.get(a.name)!;
      idByKey.set(a.key, row.id);
      const keys = configDrift(a.create.adapterConfig, row.adapterConfig);
      const switching = row.adapterType && row.adapterType !== a.create.adapterType;
      if (switching) keys.push('adapterType');
      const metaDiffers = JSON.stringify((row.metadata as { studio?: unknown } | null)?.studio ?? null) !== JSON.stringify((a.create.metadata as { studio?: unknown }).studio ?? null);
      const renamed = row.name !== a.name;
      if (keys.length > 0 || metaDiffers || renamed) {
        // merge: keep everything Paperclip added to adapterConfig, overwrite only the keys we manage
        const merged: Record<string, unknown> = { ...(row.adapterConfig ?? {}) };
        for (const k of MANAGED_CONFIG_KEYS) {
          if (a.create.adapterConfig[k] === undefined) delete merged[k];
          else merged[k] = a.create.adapterConfig[k];
        }
        await api.request('PATCH', `/agents/${row.id}`, {
          ...(switching ? { adapterType: a.create.adapterType } : {}),
          adapterConfig: merged,
          ...(metaDiffers ? { metadata: { ...((row.metadata as object | null) ?? {}), ...a.create.metadata } } : {}),
          ...(renamed ? { name: a.name } : {}),
        });
        const what = [...keys, ...(metaDiffers ? ['metadata'] : []), ...(renamed ? ['name'] : [])];
        report.updated.push({ name: a.name, keys: what });
        log(`updated agent ${a.name}: ${what.join(', ')}`);
      } else {
        report.skippedExisting.push(a.name);
      }
      continue;
    }
    const reportsTo = a.reportsToKey ? idByKey.get(a.reportsToKey) ?? null : null;
    const row = await api.request<AgentRow & { agent?: AgentRow }>('POST', `/companies/${company.id}/agents`, { ...a.create, reportsTo });
    const id = row.id ?? row.agent?.id;
    if (!id) throw new Error(`create agent ${a.name}: response had no id`);
    idByKey.set(a.key, id);
    report.created.push(a.name);
    log(`created agent ${a.name} (${id})`);
  }

  // Agents pass through preparing -> verifying -> ready. A failed config check leaves them in verifying with lifecycleError.
  const deadline = Date.now() + (opts.readyTimeoutMs ?? 120_000);
  const pending = new Set(report.created);
  while (pending.size > 0 && Date.now() < deadline) {
    const rows = asList<AgentRow>(await api.request('GET', `/companies/${company.id}/agents`), 'agents');
    for (const r of rows) {
      if (pending.has(r.name) && (r.lifecycleState === 'ready' || (r.lifecycleState === undefined && r.status && r.status !== 'paused'))) pending.delete(r.name);
    }
    if (pending.size > 0) await sleep(opts.pollMs ?? 3000);
  }
  if (pending.size > 0) {
    const rows = asList<AgentRow>(await api.request('GET', `/companies/${company.id}/agents`), 'agents');
    for (const r of rows) {
      if (pending.has(r.name)) report.notReady.push({ name: r.name, state: r.lifecycleState ?? r.status ?? 'unknown', error: r.lifecycleError ?? null });
    }
  }
  return report;
}
