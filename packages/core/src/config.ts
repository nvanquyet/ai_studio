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
    /**
     * Provider this department belongs to. Defaults to the one of its adapter (`adapterProvider`). Set it when one adapter serves several
     * providers: the `process` adapter runs the Antigravity reviewer (provider `antigravity`) and local tools (provider `local`).
     */
    provider: z.string().min(1).optional(),
    /** `process` adapter only: the command Paperclip runs for each wake-up. Path variables such as ${STUDIO_ROOT} are expanded when the config loads. */
    process: z.object({ command: z.string().min(1), args: z.array(z.string()).default([]) }).optional(),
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

const accountId = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
export const effortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
export const targetSchema = z.object({
  account: accountId, model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/), effort: effortSchema.optional(),
}).strict();
export const routeSchema = targetSchema.extend({
  mode: z.enum(['active', 'deferred', 'phase']).default('active'),
  fromPhase: z.number().int().min(0).max(5).default(1),
  fallback: targetSchema.nullable().optional(),
});
export type Target = z.infer<typeof targetSchema>;
export type Route = z.infer<typeof routeSchema>;

export const studioSchema = z
  .object({
    version: z.literal(1),
    models: z.record(z.array(z.string().min(1))).optional(),
    efforts: z.record(z.array(effortSchema)).optional(),
    cto: routeSchema.optional(),
    phaseStart: z.record(z.number().int().min(0).max(5)).optional(),
    fallbacks: z.record(targetSchema).optional(),
    company: z.object({ name: z.string().min(1), mission: z.string().default('') }),
    /**
     * Folders agents may read about but never write to or use as a working directory (for example a finished reference game). Supports ${PERSONAL},
     * ${ROOT:<name>} etc. A project may still point at one with `access: read-only` (console view only, no agents).
     */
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
    for (const [i, d] of s.departments.entries()) {
      if (d.provider && !(d.provider in s.providers)) ctx.addIssue({ code: 'custom', path: ['departments', i, 'provider'], message: `department "${d.id}" names unknown provider "${d.provider}"` });
      if (d.adapter !== 'process' && d.process) ctx.addIssue({ code: 'custom', path: ['departments', i, 'process'], message: `department "${d.id}": \`process\` is only for the process adapter` });
    }
    for (const [adapter, provider] of Object.entries(s.adapterProvider)) {
      if (!(provider in s.providers)) {
        ctx.addIssue({ code: 'custom', path: ['adapterProvider', adapter], message: `adapter "${adapter}" maps to unknown provider "${provider}"` });
      }
    }
  });

export type StudioConfig = z.infer<typeof studioSchema>;
export type DepartmentConfig = z.infer<typeof departmentSchema>;

/** The provider a department's agents run on: its own `provider`, else the one mapped to its adapter, else null. One definition for every rate limit, reviewer and account check. */
export function providerOf(studio: Pick<StudioConfig, 'adapterProvider'>, dept: Pick<DepartmentConfig, 'adapter' | 'provider'>): string | null {
  return dept.provider ?? studio.adapterProvider[dept.adapter] ?? null;
}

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
const layoutName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/, 'a plain folder name (letters, digits, space, dot, dash, underscore)');
/** An MCP server the project's agents connect to. `start` (optional) is a command that launches it (the console's "Start MCP"). */
export const mcpSchema = z.object({
  name: z.string().min(1), url: z.string().optional(), command: z.string().optional(), args: z.array(z.string()).default([]),
  start: z.string().optional(), note: z.string().optional(),
});
export type McpServer = z.infer<typeof mcpSchema>;

export const projectSchema = z
  .object({
    version: z.literal(1),
    id: idSchema,
    name: z.string().min(1),
    /**
     * Absolute path of the project repo. It can be anywhere under a declared root: ${PROJECTS} (new projects made by the studio) or a
     * workspace root of this machine, ${ROOT:<name>} (see paths.ts). Checked by pathGuard `checkProject`.
     */
    repo: z.string().min(1),
    /**
     * managed: the studio created the repo and may initialise it (git init, scaffold).
     * attached: an existing repo the studio only coordinates; it never initialises it or writes scaffold files into it.
     */
    mode: z.enum(['managed', 'attached']).default('managed'),
    /** read-only: visible in the console (status, secret scan, reports) but no agents, tasks or merges. Allowed inside readOnlyReferences. */
    access: z.enum(['write', 'read-only']).default('write'),
    /** Branch tasks start from and merge into. */
    baseBranch: z.string().regex(/^[A-Za-z0-9._/-]{1,100}$/, 'baseBranch must be a plain git branch name').default('main'),
    /** Where per-task git worktrees go (outside the repo). Default ${PROJECTS}\_worktrees\<id>. */
    worktreeDir: z.string().min(1).optional(),
    engine: z.string().min(1),
    /** Engine version the project is pinned to (informational for agents, written into CLAUDE.md). */
    engineVersion: z.string().optional(),
    /** MCP servers the project's agents use (also written to the repo's .mcp.json). */
    mcp: z.array(mcpSchema).default([]),
    /**
     * Studio layout (flow v2): one ROOT folder per game holding the repo and the asset workspaces.
     *   ROOT/<project>/          git repo (agents work in worktrees of it); <unity> is the Unity project inside it
     *   ROOT/<modeling>/         Blender sources, exports and previews (3D, Animation)
     *   ROOT/<uiux>/             UI mockups (Demo UI) and specs (Details)
     *   ROOT/<screenshots>/      playthrough and task screenshots
     *   ROOT/<reports>/          every step of the flow, readable history (CHANGES.md, history.jsonl, checks/, setup/, cto/, milestones/)
     *   ROOT/.studio/            the studio's runtime for this game (flow copy, worktrees, local config): the only hidden folder
     * Paths are folder names relative to `root`. See src/layout.ts.
     */
    layout: z.object({
      root: z.string().min(1),
      project: layoutName.default('Project'),
      unity: layoutName.optional(),
      modeling: layoutName.default('Modeling'),
      uiux: layoutName.default('UI-UX'),
      screenshots: layoutName.default('Screenshots'),
      reports: layoutName.default('Reports'),
    }).optional(),
    profile: z.string().default('lean'),
    build: z.object({ command: z.string().optional() }).default({}),
    test: z.object({ command: z.string().min(1) }),
    /** The ONE playable milestone the CTO owns: a machine-checkable playthrough plus the minimum number of retained screenshots. */
    milestone: z.object({
      name: z.string().min(1),
      playthrough: z.object({ command: z.string().min(1) }).optional(),
      shots: z.object({ dir: z.string().min(1), min: z.number().int().min(1).default(8) }).optional(),
      everyMinutes: z.number().int().min(30).default(180),
      maxFocus: z.number().int().min(1).max(12).default(6),
    }).optional(),
    /** Extra tools the asset departments may call (e.g. blender, aseprite). */
    assetTools: z.array(z.string()).default([]),
    accounts: z.record(z.string().min(1), accountId).default({}),
    routes: z.record(idSchema, routeSchema).optional(),
    flow: z.object({
      codePaths: z.array(z.string()).default(['**']),
      excludePaths: z.array(z.string()).default([]),
      l2Paths: z.array(z.string()).optional(),
      bannedPatterns: z.array(z.string().min(1).max(500).refine((pattern) => {
        try { new RegExp(pattern); return true; } catch { return false; }
      }, 'invalid banned regex')).default([]),
      brief: z.string().default('design/MASTER_BRIEF.md'),
      gdd: z.string().default('design/gdd/00-imported.md'),
      reference: z.string().default('design/REFERENCE.md'),
      /** Project-specific production method the CTO plans by (lanes, pipeline, slices). Missing file: the generic method in planner.ts. */
      method: z.string().default('design/PRODUCTION_METHOD.md'),
      /** Project-specific MUST rules the independent reviewer adds to its rubric. Optional. */
      rubric: z.string().default('design/REVIEW_RUBRIC.md'),
      /**
       * Changes touching these paths run the QA test command; a change touching none of them skips it (art outside the engine, docs).
       * Default: the Unity project folder when there is one (layout.unity, or a single UNITY_PROJECT_* folder in the repo), else everything.
       */
      testPaths: z.array(z.string()).optional(),
      /** Push the base branch to origin after each merge. Off by default: the studio never pushes unless the project asks for it. */
      push: z.boolean().default(false),
      /** Agent runs (wake-ups) allowed per hour for the whole project. Stops a broken card or a stuck loop from draining quota. */
      maxRunsPerHour: z.number().int().min(1).max(500).default(40),
      /** Brief and GDD must contain the required sections before Start (strict), or only warn (warn). */
      inputCheck: z.enum(['strict', 'warn']).default('warn'),
    }).optional(),
  });
export type ProjectConfig = z.infer<typeof projectSchema>;
