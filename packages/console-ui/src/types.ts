export type Role = 'owner' | 'viewer';
export interface Me { name: string; role: Role }
export interface LayoutPaths { root: string; project: string; unity: string | null; unityRel: string | null; modeling: string; model3d: string; animation: string; references: string; uiux: string; uiDemo: string; uiDetails: string; screenshots: string; reports: string }
export interface AppInfo {
  mode: 'hub' | 'game'; me: Me | null; port: number; hubUrl: string;
  game: { id: string; name: string; root: string | null; repo: string; engine: string; engineVersion: string | null; baseBranch: string; layout: LayoutPaths | null } | null;
}
export interface GameRow { id: string; name: string; root: string; port: number; open: boolean; unityVersion: string | null; url: string }

export interface Check { id: string; group: string; label: string; ok: boolean; level: 'error' | 'warn'; detail: string; fix?: string }
export interface CheckReport { ok: boolean; checks: Check[]; errors: Check[]; warnings: Check[]; report?: string }
export interface InputItem { doc: 'brief' | 'gdd'; id: string; title: string; ok: boolean; level: 'error' | 'warn'; hint: string }
export interface InputReport { ok: boolean; items: InputItem[]; missing: InputItem[] }
export interface SetupStep { id: 'layout' | 'unity' | 'mcp' | 'input' | 'check'; title: string; status: 'done' | 'todo' | 'warn'; detail: string }
export interface Setup { steps: SetupStep[]; brief: { brief: string; gdd: string; reference: string }; guide: { path: string; owner: string; purpose: string }[]; editors: { version: string; path: string }[]; imports?: string[] }
export interface McpState { name: string; kind: 'http' | 'stdio'; ok: boolean; detail: string; canStart: boolean }
export interface Job { id: string; kind: string; done: boolean; ok: boolean | null; lines: string[]; report: string }

/** What the dispatcher knows of a card's work (null until the card is issued). */
export interface CardWork { worker?: string; account?: string; branch?: string; runs: number; retries: number; reviewFails: number; lastRun?: string; error?: string; retryAt?: number; parked: string | null; held: boolean; checks?: { test?: string; review?: string; cto?: string }; direction?: string; files: number }
export interface Node { id: string; title: string; body: string; phase: number; department: string; after: string[]; status: string; identifier: string | null; issue?: string; priority?: string; labels?: string[]; review?: string[]; gate?: string | null; work?: CardWork | null }
export interface GraphNode { id: string; kind: string; label: string; sub?: string; status: string; department?: string; ref?: string; account?: string }
export interface Flow {
  running: boolean; readOnly: boolean; phase: number; finished: boolean; pending: boolean; busy?: string; error?: string;
  gate?: { key: string; title: string }; log: string[]; chat: { id?: string; who: string; at: string; text: string; pending?: boolean }[];
  quota: Record<string, number>; tokens: Record<string, number>; nodes: Node[]; ready: boolean;
  phases: { phase: number; done: number; total: number; percent: number }[]; overall: number;
  roles: { role: string; account: string; model: string; active: boolean; fallback?: string }[];
  tasks: { id: string; identifier: string; title: string; status: string; updated?: string; error?: string }[];
  autoPaused: string | null; hold?: string[]; down: Record<string, string>; parked: { identifier: string; why: string }[];
}
export interface QuotaWindow { name: string; remaining: number; reset: string }
export interface UsageAccount { id: string; provider: string; kind: string; label: string; tokens: number; costUsd: number; apiRuns: number; subRuns: number; limits: { monthlyTokens?: number; monthlyBudgetUsd?: number }; percentTokens: number | null; percentBudget: number | null }
/** The console snapshot: the office graph data (nodes, edges, cards...) plus the flow, usage and quota of this game. */
export interface Snapshot { flow: Flow | null; error?: string; usage?: { accounts: UsageAccount[] }; balances?: Record<string, QuotaWindow[]>; [k: string]: unknown }

export interface TaskRow { id: string; identifier: string; title: string; status: string; priority: string; department: string | null; agent: string | null; level: string; updatedAt: string | null; branch: string | null }
export interface TaskDetail {
  task: TaskRow; description: string; comments: { who: string; at: string; body: string }[];
  workspace: { cwd: string; branch: string; base: string; exists: boolean } | null;
  files: { path: string; kind: string; bytes: number | null }[]; diff: string; diffTruncated: boolean; merged: boolean;
  steps: { key: string; label: string; state: 'done' | 'current' | 'todo' | 'blocked'; note?: string }[];
  evidence?: { checks?: { test?: string; review?: string; cto?: string }; parkedWhy?: string; error?: string };
  commits?: string[];
}
