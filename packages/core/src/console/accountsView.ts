import { resolveAccount, type AccountsConfig } from '../accounts.js';
import { ADAPTER_OF_PROVIDER, LOGIN, accountWhere, type LoginState } from '../accountsStatus.js';
import { departmentsForProfile, type ProjectConfig, type StudioConfig } from '../config.js';

export interface AccountRow {
  id: string; provider: string; kind: string; label: string; where: string; secretRef: string | null; models: string[];
  state: LoginState;
  /** shell command that logs this account in (subscription accounts with their own directory) */
  loginCommand: string | null;
  usedBy: { project: string; departments: string[] }[];
  defaultFor: string[];
}
export interface MatrixRow { department: string; departmentName: string; adapter: string; model: string | null; account: string; source: string; override: string | null }
export interface ProjectAccounts {
  id: string; name: string; profile: string;
  overrides: { key: string; account: string }[];
  rows: MatrixRow[];
}
export interface AccountsView {
  accounts: AccountRow[];
  projects: ProjectAccounts[];
  /** provider -> models seen in departments, to offer as "provider:model" keys */
  models: Record<string, string[]>;
  departments: { id: string; name: string; provider: string | null; account: string }[];
}

/** Everything the Accounts page shows, as plain data. `states` come from loginState() (slow, so the caller caches them). */
export function buildAccountsView(studio: StudioConfig, cfg: AccountsConfig, projects: readonly ProjectConfig[], states: Readonly<Record<string, LoginState>>): AccountsView {
  const usedBy = new Map<string, Map<string, Set<string>>>();
  const matrices: ProjectAccounts[] = projects.map((p) => {
    const rows: MatrixRow[] = [];
    for (const d of departmentsForProfile(studio, p.profile)) {
      const r = resolveAccount(studio, cfg, p, d);
      if (!r) continue;
      rows.push({ department: d.id, departmentName: d.name, adapter: d.adapter, model: d.model ?? null, account: r.id, source: r.source, override: r.override });
      const byProject = usedBy.get(r.id) ?? new Map<string, Set<string>>();
      byProject.set(p.id, new Set([...(byProject.get(p.id) ?? []), d.id]));
      usedBy.set(r.id, byProject);
    }
    return { id: p.id, name: p.name, profile: p.profile, overrides: Object.entries(p.accounts).map(([key, account]) => ({ key, account })), rows };
  });

  const accounts: AccountRow[] = Object.entries(cfg.accounts).map(([id, a]) => {
    const adapter = ADAPTER_OF_PROVIDER[a.provider];
    const login = adapter ? LOGIN[adapter] : undefined;
    return {
      id, provider: a.provider, kind: a.kind, label: a.label, where: accountWhere(a), secretRef: a.secretRef ?? null, models: a.models,
      state: states[id] ?? { kind: 'unknown', text: 'not checked yet' },
      loginCommand: a.kind === 'subscription' && a.home && login ? `pnpm accounts login ${id}` : null,
      usedBy: [...(usedBy.get(id) ?? new Map()).entries()].map(([project, depts]) => ({ project, departments: [...depts] })),
      defaultFor: studio.departments.filter((d) => d.account === id).map((d) => d.id),
    };
  });

  const models: Record<string, string[]> = {};
  for (const d of studio.departments) {
    const prov = studio.adapterProvider[d.adapter];
    if (prov && d.model) models[prov] = [...new Set([...(models[prov] ?? []), d.model])];
  }
  return { accounts, projects: matrices, models, departments: studio.departments.map((d) => ({ id: d.id, name: d.name, provider: studio.adapterProvider[d.adapter] ?? null, account: d.account })) };
}
