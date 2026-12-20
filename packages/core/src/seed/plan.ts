import path from 'node:path';
import { routesFor, routedDepartment, accountEnv, resolveAccount, type AccountsConfig } from '../accounts.js';
import { departmentsForProfile, providerOf, type AdapterType, type DepartmentConfig, type ProjectConfig, type StudioConfig } from '../config.js';
import { checkWorkingDir, type PathGuardOptions } from '../pathGuard.js';

/** Paperclip's fixed agent role enum (packages/shared constants AGENT_ROLES). */
export type PaperclipRole = 'ceo' | 'cto' | 'cmo' | 'cfo' | 'security' | 'engineer' | 'designer' | 'pm' | 'qa' | 'devops' | 'researcher' | 'general';

/** Our department -> closest Paperclip role. Unknown departments fall back to "general". */
export const DEPARTMENT_ROLE: Record<string, PaperclipRole> = {
  'chief-of-staff': 'general',
  pmo: 'pm',
  design: 'designer',
  engineering: 'engineer',
  qa: 'qa',
  'art-2d': 'designer',
  'art-3d': 'designer',
  animation: 'designer',
  'tech-art': 'designer',
  audio: 'designer',
  narrative: 'general',
  security: 'security',
  devops: 'devops',
  liveops: 'researcher',
  marketing: 'cmo',
  'agent-ops': 'general',
  finance: 'cfo',
};

export interface ExistingState {
  /** names of agents already in the company */
  agentNames: ReadonlySet<string>;
  /** secret name -> secret id */
  secrets: ReadonlyMap<string, string>;
}

export interface AgentPlan {
  /** stable key: `<department>/<role>` (unique within one project) */
  key: string;
  /** `<Department> / <Role> [<project id>]`: agents are per project so each project can use its own accounts */
  name: string;
  /** name used before agents were per project; an agent with this name working in this project's repo is renamed, not duplicated */
  legacyName: string;
  project: string;
  department: string;
  roleId: string;
  /** key of the agent this one reports to, if any */
  reportsToKey: string | null;
  create: {
    name: string;
    role: PaperclipRole;
    title: string;
    capabilities: string;
    adapterType: AdapterType;
    adapterConfig: Record<string, unknown>;
    budgetMonthlyCents: number;
    metadata: Record<string, unknown>;
  };
  /** true when an agent with this name already exists (seed is idempotent) */
  exists: boolean;
}

export interface SeedPlan {
  company: { name: string; description: string };
  agents: AgentPlan[];
  /** departments or agents that cannot be created yet, with the reason */
  problems: string[];
  warnings: string[];
}

const baseName = (d: DepartmentConfig, roleTitle: string) => `${d.name} / ${roleTitle}`;

/**
 * Pure: turn config + the current Paperclip state into the list of agents to create.
 * Never performs I/O. A problem (missing secret, path outside the allowed roots, unsupported api_key adapter)
 * removes the agent from the plan instead of failing the whole seed.
 */
export function planSeed(studio: StudioConfig, accounts: AccountsConfig, project: ProjectConfig, existing: ExistingState, guard: PathGuardOptions): SeedPlan {
  const problems: string[] = [];
  const warnings: string[] = [];
  const routes = routesFor(studio, accounts, project);
  const profile = departmentsForProfile(studio, project.profile);
  const depts = studio.departments.filter((d) => profile.includes(d) || (routes[d.id] && routes[d.id]!.mode !== 'deferred'))
    .map((d) => routes[d.id] ? routedDepartment(d, routes[d.id]!, accounts) : d);

  const guardVerdict: { ok: boolean; reason?: string } = project.access === 'read-only'
    ? { ok: false, reason: 'read-only project: it is watched from the console, no agents work on it' }
    : checkWorkingDir(project.repo, guard);
  if (!guardVerdict.ok) {
    return {
      company: { name: studio.company.name, description: studio.company.mission },
      agents: [],
      problems: [`project "${project.id}": ${guardVerdict.reason}`],
      warnings,
    };
  }

  const inProfile = new Set(depts.map((d) => d.id));
  const agents: AgentPlan[] = [];

  for (const d of depts) {
    const resolved = resolveAccount(studio, accounts, project, d);
    let blocked: string | null = null;
    let env: Record<string, unknown> = {};
    if (!resolved) blocked = 'its account does not exist in accounts.yaml';
    else {
      const r = accountEnv(d.adapter, resolved.account, existing.secrets);
      env = r.env;
      if (r.problem) blocked = r.problem;
    }
    if (blocked) {
      problems.push(`department ${d.id}: ${blocked}`);
      continue;
    }

    const lead = d.roles[0]!;
    for (const r of d.roles) {
      const key = `${d.id}/${r.id}`;
      let reportsToKey: string | null = null;
      if (r.id !== lead.id) {
        const boss = d.roles.find((x) => x.id === (r.reportsTo ?? lead.id)) ?? lead;
        reportsToKey = `${d.id}/${boss.id}`;
      } else if (d.id === 'pmo') {
        reportsToKey = inProfile.has('chief-of-staff') ? 'chief-of-staff/chief-of-staff' : null;
      } else if (d.id !== 'chief-of-staff') {
        const pmo = depts.find((x) => x.id === 'pmo');
        reportsToKey = pmo ? `pmo/${pmo.roles[0]!.id}` : null;
      }

      const adapterConfig: Record<string, unknown> = {
        cwd: project.repo,
        timeoutSec: 3600,
        maxTurnsPerRun: 60,
      };
      if (d.model) adapterConfig.model = d.model;
      const effort = routes[d.id]?.effort;
      if (effort && d.adapter === 'codex_local') adapterConfig.modelReasoningEffort = effort;
      if (effort && d.adapter === 'claude_local') adapterConfig.effort = effort;
      if (d.provider === 'antigravity') {
        const dir = path.join(guard.allowedRoots[0]!, '_flows', project.id);
        adapterConfig.command = process.execPath;
        adapterConfig.args = [path.join(dir, 'scripts', d.id === 'cross-review' ? 'agyReview.mjs' : 'agyWorker.mjs')];
        env = { ...env, AGY_MODEL: d.model, ...(effort ? { AGY_EFFORT: effort } : {}) };
        delete adapterConfig.maxTurnsPerRun;
        delete adapterConfig.model;
      }
      // The process adapter has no model switch: the command picks it up from AGY_MODEL (see scripts/agy-review.mjs).
      if (d.adapter === 'process' && d.process) {
        adapterConfig.command = d.process.command;
        adapterConfig.args = d.process.args;
        delete adapterConfig.model;
        delete adapterConfig.maxTurnsPerRun;
        if (d.model) env = { ...env, AGY_MODEL: d.model };
      }
      // Claude agents run through the official `claude` CLI installed on this machine. The default ACP lane bundles an older Claude Code that refuses newer models (claude-sonnet-5-5 needs >= 2.1.284).
      if (d.adapter === 'claude_local') adapterConfig.engine = 'cli';
      if (Object.keys(env).length > 0) adapterConfig.env = env;

      const legacyName = baseName(d, r.title);
      const name = `${legacyName} [${project.id}]`;
      agents.push({
        key,
        name,
        legacyName,
        project: project.id,
        department: d.id,
        roleId: r.id,
        reportsToKey,
        create: {
          name,
          role: DEPARTMENT_ROLE[d.id] ?? 'general',
          title: r.title,
          capabilities: `${d.name}: ${r.title}. Skills: ${d.skills.join(', ') || 'none'}.`,
          adapterType: d.adapter,
          adapterConfig,
          budgetMonthlyCents: Math.round(d.budgetMonthlyUsd * 100 / d.roles.length),
          metadata: {
            studio: {
              department: d.id, role: r.id, project: project.id, provider: providerOf(studio, d), reviewers: d.reviewers,
              account: { id: resolved!.id, kind: resolved!.account.kind, label: resolved!.account.label, source: resolved!.source },
            },
          },
        },
        exists: existing.agentNames.has(name),
      });
    }
  }

  // A department with a subscription adapter whose provider is rate limited is only a warning: the cap lives in studio.yaml.
  for (const d of depts) {
    if (!providerOf(studio, d)) warnings.push(`department ${d.id}: adapter ${d.adapter} has no provider mapping (no concurrency cap)`);
  }
  return { company: { name: studio.company.name, description: studio.company.mission }, agents, problems, warnings };
}

/** Creation order such that every agent comes after the agent it reports to. Throws on a cycle or unknown boss. */
export function creationOrder(agents: readonly AgentPlan[]): AgentPlan[] {
  const byKey = new Map(agents.map((a) => [a.key, a]));
  const done = new Set<string>();
  const out: AgentPlan[] = [];
  let progressed = true;
  while (out.length < agents.length && progressed) {
    progressed = false;
    for (const a of agents) {
      if (done.has(a.key)) continue;
      if (a.reportsToKey && !done.has(a.reportsToKey)) {
        if (!byKey.has(a.reportsToKey)) {
          // boss was dropped from the plan (problem): report to nobody rather than failing
          out.push({ ...a, reportsToKey: null });
        } else continue;
      } else out.push(a);
      done.add(a.key);
      progressed = true;
    }
  }
  if (out.length < agents.length) throw new Error('reporting cycle among agents: ' + agents.filter((a) => !done.has(a.key)).map((a) => a.key).join(', '));
  return out;
}
