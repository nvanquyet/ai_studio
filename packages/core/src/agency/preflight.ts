import path from 'node:path';
import type { AccountsConfig } from '../accounts.js';
import { isActive, routesFor } from '../accounts.js';
import type { ProjectConfig, StudioConfig } from '../config.js';
import { layoutDirs, layoutPaths } from '../layout.js';
import { checkProject } from '../pathGuard.js';
import type { PathVars } from '../paths.js';
import { checkInput } from './inputCheck.js';
import type { Brief } from './state.js';

/**
 * Preflight: everything that would make a started flow spin without producing anything, checked BEFORE Start.
 * Start refuses while any `error` check fails; the console's Check button shows the same list. Pure apart from the injected io.
 */
export interface Check { id: string; group: string; label: string; ok: boolean; level: 'error' | 'warn'; detail: string; fix?: string }
export interface PreflightReport { ok: boolean; checks: Check[]; errors: Check[]; warnings: Check[] }
export interface PreflightIo {
  exists(p: string): boolean;
  read(p: string): string;
  git(repo: string, args: string[]): string;
  which(cmd: string): boolean;
  login(accountId: string): { kind: string; text: string };
  mcp(): Promise<{ name: string; ok: boolean; detail: string }[]>;
  paperclip(): Promise<boolean>;
  unityEditor(version: string): string | null;
}

/** The CLI each provider's agents and decisions run through. */
export const PROVIDER_CLI: Record<string, string> = { claude: 'claude', openai: 'codex', antigravity: 'agy', google: 'gemini' };

export async function preflight(p: ProjectConfig, cfg: { studio: StudioConfig; accounts: AccountsConfig }, vars: PathVars, brief: Brief, io: PreflightIo, phase = 1): Promise<PreflightReport> {
  const checks: Check[] = [];
  const add = (c: Omit<Check, 'level'> & { level?: Check['level'] }) => checks.push({ level: 'error', ...c });

  // Paths
  const pathProblems = checkProject(p, cfg.studio, vars);
  add({ id: 'paths', group: 'Project', label: 'Paths pass the guard', ok: !pathProblems.length, detail: pathProblems.join('; ') || p.repo });
  if (p.access !== 'write') add({ id: 'access', group: 'Project', label: 'Writable project', ok: false, detail: 'read-only projects are watched only' });

  // Layout
  if (p.layout) {
    const l = layoutPaths(p.layout);
    add({ id: 'layout', group: 'Layout', label: 'ROOT/.studio/layout.json', ok: io.exists(l.marker), detail: l.marker, fix: 'Hub › Create game on the same ROOT (adds only what is missing)' });
    const missing = layoutDirs(p.layout).filter((d) => !io.exists(path.join(l.root, d)));
    add({ id: 'layout-dirs', group: 'Layout', label: 'Standard folders', ok: !missing.length, level: 'warn', detail: missing.length ? 'missing: ' + missing.join(', ') : 'Project, Modeling, UI-UX, Screenshots, Reports, .studio', fix: 'Hub › Create game on the same ROOT' });
  }

  // Repo
  const isGit = io.exists(path.join(p.repo, '.git'));
  add({ id: 'git', group: 'Repo', label: 'Git repository', ok: isGit, detail: p.repo });
  if (isGit) {
    let branch = '', head = '', dirty = '';
    try { branch = io.git(p.repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(); } catch { /* none */ }
    try { head = io.git(p.repo, ['rev-parse', '--verify', 'HEAD']).trim(); } catch { /* no commit */ }
    try { dirty = io.git(p.repo, ['status', '--porcelain']).trim(); } catch { /* ignore */ }
    add({ id: 'commit', group: 'Repo', label: 'Has a first commit', ok: !!head, detail: head ? head.slice(0, 9) : 'no commit', fix: 'commit the scaffold' });
    add({ id: 'branch', group: 'Repo', label: `On ${p.baseBranch}`, ok: branch === p.baseBranch, detail: branch || '?', fix: `git checkout ${p.baseBranch} in ${p.repo}` });
    add({ id: 'clean', group: 'Repo', label: 'No uncommitted changes', ok: !dirty, detail: dirty ? dirty.split(/\r?\n/).slice(0, 5).join(', ') : 'clean', fix: 'commit or stash them (merges need a clean base)' });
  }

  // Unity
  if (p.engine === 'unity') {
    const unityRel = p.layout?.unity;
    const unity = unityRel ? path.join(p.repo, unityRel) : null;
    if (unity) {
      const pv = path.join(unity, 'ProjectSettings', 'ProjectVersion.txt');
      const created = io.exists(pv);
      add({ id: 'unity-project', group: 'Unity', label: 'Unity project created by the Editor', ok: created, detail: created ? unity : `${pv} missing`, fix: 'Setup › Create Unity project' });
      const version = created ? /m_EditorVersion:\s*(\S+)/.exec(io.read(pv))?.[1] ?? '' : p.engineVersion ?? '';
      if (created && p.engineVersion) add({ id: 'unity-version', group: 'Unity', label: 'Version matches the config', ok: version === p.engineVersion, level: 'warn', detail: `${version} (config ${p.engineVersion})` });
      const editor = version ? io.unityEditor(version) : null;
      add({ id: 'unity-editor', group: 'Unity', label: `Unity ${version || '?'} installed`, ok: !!editor, detail: editor ?? 'not found (UNITY_EDITOR or Unity Hub folders)', fix: 'install it with Unity Hub, or set UNITY_EDITOR' });
      add({ id: 'unity-tool', group: 'Unity', label: 'tools/studio-unity.mjs', ok: io.exists(path.join(p.repo, 'tools', 'studio-unity.mjs')), detail: 'test / playthrough / shot runner', fix: 'Hub › Create game on the same ROOT' });
      if (created) {
        add({ id: 'unity-studio', group: 'Unity', label: 'Studio Unity tools installed', ok: io.exists(path.join(unity, 'Assets', '_Studio', 'Editor', 'StudioBatch.cs')), detail: 'Assets/_Studio', fix: 'Setup › Create / Update Unity project' });
        let tracked = '';
        try { tracked = io.git(p.repo, ['ls-files', '--', unityRel + '/Library', unityRel + '/Temp']).trim(); } catch { /* ignore */ }
        add({ id: 'unity-ignore', group: 'Unity', label: 'Library/ and Temp/ not in git', ok: !tracked, detail: tracked ? tracked.split(/\r?\n/).slice(0, 3).join(', ') : 'ignored' });
        const manifest = path.join(unity, 'Packages', 'manifest.json');
        const deps = io.exists(manifest) ? io.read(manifest) : '';
        add({ id: 'unity-tests', group: 'Unity', label: 'Test Framework package', ok: deps.includes('com.unity.test-framework'), level: 'warn', detail: 'needed by the QA gate' });
        if (p.mcp.some((m) => /unity/i.test(m.name))) add({ id: 'unity-mcp-pkg', group: 'Unity', label: 'MCP for Unity package', ok: /unity-mcp|com\.coplaydev/i.test(deps), level: 'warn', detail: 'needed for UnityMCP', fix: 'add it in the Unity step packages' });
      }
    }
  }
  add({ id: 'test', group: 'Repo', label: 'QA test command', ok: !!p.test.command.trim(), detail: p.test.command });

  // Input
  const input = checkInput(brief);
  const strict = p.flow?.inputCheck === 'strict';
  for (const i of input.items.filter((x) => !x.ok)) {
    add({ id: 'input-' + i.doc + '-' + i.id, group: 'Input', label: `${i.doc === 'brief' ? 'Master Brief' : 'GDD'}: ${i.title}`, ok: false, level: strict && i.level === 'error' ? 'error' : 'warn', detail: i.hint });
  }
  if (input.ok) add({ id: 'input', group: 'Input', label: 'Master Brief and GDD complete', ok: true, detail: `${input.items.filter((x) => x.ok).length} sections` });

  // Accounts: every route active in this phase needs its CLI and a login. Fallbacks only warn.
  const routes = routesFor(cfg.studio, cfg.accounts, p);
  const seen = new Set<string>();
  for (const [role, route] of Object.entries(routes)) {
    if (!isActive(route, Math.max(1, phase))) continue;
    for (const [target, primary] of [[route, true], [route.fallback, false]] as const) {
      if (!target) continue;
      const key = target.account + (primary ? '' : '?');
      if (seen.has(target.account) || seen.has(key)) continue;
      seen.add(primary ? target.account : key);
      const acc = cfg.accounts.accounts[target.account];
      if (!acc) { add({ id: 'acc-' + target.account, group: 'Accounts', label: target.account, ok: false, detail: 'unknown account' }); continue; }
      const cli = PROVIDER_CLI[acc.provider];
      const level = primary ? 'error' : 'warn';
      if (cli && acc.kind !== 'api_key') add({ id: 'cli-' + target.account, group: 'Accounts', label: `${cli} CLI for ${target.account}`, ok: io.which(cli), level, detail: `used by ${role}${primary ? '' : ' (fallback)'}`, fix: `install the ${cli} CLI (see docs/SETUP-NEW-MACHINE.md), then Re-check on Team & accounts` });
      const st = io.login(target.account);
      const loggedIn = ['logged_in', 'api_key', 'no_login'].includes(st.kind);
      add({ id: 'login-' + target.account, group: 'Accounts', label: `${target.account} signed in`, ok: loggedIn, level: st.kind === 'unknown' ? 'warn' : level, detail: st.text, fix: acc.kind === 'api_key' ? 'Team & accounts › Save key' : 'Team & accounts › Sign in on ' + target.account });
    }
  }

  // MCP and Paperclip
  for (const m of await io.mcp()) add({ id: 'mcp-' + m.name, group: 'MCP', label: m.name, ok: m.ok, level: 'warn', detail: m.detail, fix: 'optional: open the Unity Editor yourself, or untick the server in Setup › MCP' });
  add({ id: 'paperclip', group: 'Studio', label: 'Paperclip reachable', ok: await io.paperclip(), detail: 'control plane on port 3100', fix: 'run START-STUDIO.cmd' });

  const errors = checks.filter((c) => !c.ok && c.level === 'error');
  return { ok: !errors.length, checks, errors, warnings: checks.filter((c) => !c.ok && c.level === 'warn') };
}

/** Markdown for ROOT/Reports/checks/. */
export function preflightMarkdown(r: PreflightReport): string {
  const mark = (c: Check) => c.ok ? 'OK' : c.level === 'error' ? 'FAIL' : 'WARN';
  return [`Result: ${r.ok ? 'READY' : r.errors.length + ' blocking problem(s)'}, ${r.warnings.length} warning(s)`, '',
    '| Group | Check | Result | Detail | Fix |', '|---|---|---|---|---|',
    ...r.checks.map((c) => `| ${c.group} | ${c.label} | ${mark(c)} | ${c.detail.replace(/\|/g, '/')} | ${c.ok ? '' : (c.fix ?? '').replace(/\|/g, '/')} |`)].join('\n');
}
