import { z } from 'zod';

/** Adapter types we plan to use. Matches Paperclip's built-in adapterType keys. */
export const ADAPTER_TYPES = [
  'claude_local',
  'codex_local',
  'gemini_local',
  'hermes_local',
  'opencode_local',
  'process',
  'http',
] as const;
export type AdapterType = (typeof ADAPTER_TYPES)[number];

const idSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,31}$/, 'id must be kebab-case, 2-32 chars, start with a letter');

export const roleSchema = z.object({
  id: idSchema,
  title: z.string().min(1),
  /** Role id (in the same department or the lead of another) this role reports to. Empty = department lead. */
  reportsTo: idSchema.optional(),
  /** Role prompt file, relative to agents/<department>/ */
  prompt: z.string().optional(),
});

export const departmentSchema = z
  .object({
    id: idSchema,
    name: z.string().min(1),
    roles: z.array(roleSchema).min(1),
    adapter: z.enum(ADAPTER_TYPES),
    /** Model id for the adapter. Optional: some adapters (hermes) choose the model outside Paperclip. */
    model: z.string().min(1).optional(),
    /** Default account (id from accounts.yaml) this department's agents log in as. A project can override it. */
    account: idSchema,
    maxConcurrent: z.number().int().min(1).max(20).default(1),
    budgetMonthlyUsd: z.number().min(0).default(0),
    skills: z.array(z.string().min(1)).default([]),
    /** Departments whose agents review this department's output (ids). */
    reviewers: z.array(idSchema).default([]),
    /** Key into tool-policy.yaml */
    toolPolicy: z.string().min(1).default('default'),
    /** Whether agents here may write source code or design docs. Used by the path guard / tool policy. */
    writeScopes: z.array(z.string()).default([]),
  })
  .superRefine((d, ctx) => {
    if (d.reviewers.includes(d.id)) {
      ctx.addIssue({ code: 'custom', path: ['reviewers'], message: `department "${d.id}" cannot review itself` });
    }
    const roleIds = new Set<string>();
    for (const [i, r] of d.roles.entries()) {
      if (roleIds.has(r.id)) {
        ctx.addIssue({ code: 'custom', path: ['roles', i, 'id'], message: `duplicate role id "${r.id}" in department "${d.id}"` });
      }
      roleIds.add(r.id);
    }
  });

export const providerSchema = z.object({
  /** Max agents running at once across all departments using this provider (protects subscription rate limits). */
  maxConcurrent: z.number().int().min(1).max(50),
  /** Free-form note, e.g. which account/plan is expected to be logged in. */
  note: z.string().optional(),
});

export const studioSchema = z
  .object({
    version: z.literal(1),
    company: z.object({ name: z.string().min(1), mission: z.string().default('') }),
    /** Folders agents may read about but never write to or use as a working directory (for example a reference project). Supports ${PERSONAL} etc. */
    readOnlyReferences: z.array(z.string().min(1)).default([]),
    /** provider key (claude, openai, google, nous, local) -> limits */
    providers: z.record(z.string(), providerSchema).default({}),
    /** Which provider an adapter belongs to, for the rate limit above. */
    adapterProvider: z.record(z.enum(ADAPTER_TYPES), z.string()).default({}),
    departments: z.array(departmentSchema).min(1),
    /** profile name -> department ids that are enabled */
    profiles: z.record(z.string(), z.array(idSchema).min(1)).default({}),
  })
  .superRefine((s, ctx) => {
    const ids = new Set<string>();
    for (const [i, d] of s.departments.entries()) {
      if (ids.has(d.id)) ctx.addIssue({ code: 'custom', path: ['departments', i, 'id'], message: `duplicate department id "${d.id}"` });
      ids.add(d.id);
    }
    for (const [i, d] of s.departments.entries()) {
      for (const r of d.reviewers) {
        if (!ids.has(r)) ctx.addIssue({ code: 'custom', path: ['departments', i, 'reviewers'], message: `department "${d.id}" has unknown reviewer "${r}"` });
      }
    }
    for (const [name, list] of Object.entries(s.profiles)) {
      for (const id of list) {
        if (!ids.has(id)) ctx.addIssue({ code: 'custom', path: ['profiles', name], message: `profile "${name}" lists unknown department "${id}"` });
      }
    }
    for (const [adapter, provider] of Object.entries(s.adapterProvider)) {
      if (!(provider in s.providers)) {
        ctx.addIssue({ code: 'custom', path: ['adapterProvider', adapter], message: `adapter "${adapter}" maps to unknown provider "${provider}"` });
      }
    }
  });

export type StudioConfig = z.infer<typeof studioSchema>;
export type DepartmentConfig = z.infer<typeof departmentSchema>;

/** Departments enabled by a profile; throws on an unknown profile. */
export function departmentsForProfile(cfg: StudioConfig, profile: string): DepartmentConfig[] {
  const wanted = cfg.profiles[profile];
  if (!wanted) throw new Error(`unknown profile "${profile}" (have: ${Object.keys(cfg.profiles).join(', ') || 'none'})`);
  const set = new Set(wanted);
  return cfg.departments.filter((d) => set.has(d.id));
}

/**
 * A project: where its repo is, how it is tested, which departments work on it and which accounts they use.
 * `accounts` overrides the departments' default accounts for this project only. Keys, most specific first:
 *   <department id>        e.g. engineering: codex-b           (one department)
 *   <provider>:<model>     e.g. "claude:claude-opus-5-5": ...  (one model of a provider)
 *   <provider>             e.g. claude: claude-a1              (every department on that provider)
 * Values are account ids from accounts.yaml (subscription logins or API keys).
 */
export const projectSchema = z
  .object({
    version: z.literal(1),
    id: idSchema,
    name: z.string().min(1),
    /** Absolute path of the project repo. Must be under an allowed root (checked by pathGuard). */
    repo: z.string().min(1),
    engine: z.string().min(1),
    /** Engine version the project is pinned to (informational for agents, written into CLAUDE.md). */
    engineVersion: z.string().optional(),
    /** MCP servers the project's agents use (also written to the repo's .mcp.json). */
    mcp: z.array(z.object({ name: z.string().min(1), url: z.string().optional(), command: z.string().optional(), args: z.array(z.string()).default([]) })).default([]),
    profile: z.string().default('lean'),
    build: z.object({ command: z.string().optional() }).default({}),
    test: z.object({ command: z.string().min(1) }),
    /** Extra tools the asset departments may call (e.g. blender, aseprite). */
    assetTools: z.array(z.string()).default([]),
    accounts: z.record(z.string().min(1), idSchema).default({}),
  });
export type ProjectConfig = z.infer<typeof projectSchema>;
