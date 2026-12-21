import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { LoginState } from '../accountsStatus.js';
import type { ProjectConfig } from '../config.js';
import type { PreflightIo } from '../agency/preflight.js';
import { commandExists, mcpStatus } from './mcp.js';
import { installedEditors } from './unity.js';

/** The real machine behind preflight (console Check/Start and `pnpm layout check`): files, git, CLIs, logins, MCP, Paperclip, Unity editors. */
export function machineIo(p: ProjectConfig, o: { logins: Record<string, LoginState>; paperclip: () => Promise<boolean> }): PreflightIo {
  const editors = installedEditors();
  return {
    exists: existsSync,
    read: (f) => readFileSync(f, 'utf8'),
    git: (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }),
    which: commandExists,
    login: (id) => o.logins[id] ?? { kind: 'unknown', text: 'login state not known yet' },
    mcp: async () => (await mcpStatus(p.mcp)).map((m) => ({ name: m.name, ok: m.ok, detail: m.detail })),
    paperclip: o.paperclip,
    unityEditor: (v) => editors.find((e) => e.version === v)?.path ?? null,
  };
}
