import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import type { ProjectConfig } from '../config.js';
import { LAYOUT_GUIDE, layoutDirs, layoutPaths } from '../layout.js';
import { checkInput } from '../agency/inputCheck.js';
import type { Brief } from '../agency/state.js';
import type { LayoutMarker } from '../studioLayout/scaffold.js';
import type { PathVars } from '../paths.js';
import { flowDirOf } from '../layout.js';
import { readBrief } from '../agency/state.js';

/**
 * One console per game. The hub (no --root) lists the studio-layout games and opens each one's own console on its own port;
 * a game console (--root) shows and runs that game only. Ports live in ROOT/.studio/layout.json.
 */
export const HUB_PORT = 3200;
export const FIRST_GAME_PORT = 3201;

export const markerOf = (root: string): LayoutMarker | null => {
  try { return JSON.parse(readFileSync(path.join(root, '.studio', 'layout.json'), 'utf8')) as LayoutMarker; } catch { return null; }
};

/** The game's console port: from its marker, else the first port above every port already given out (then saved in the marker). */
export function portOf(root: string, otherRoots: readonly string[]): number {
  const m = markerOf(root);
  if (m?.port) return m.port;
  const used = new Set(otherRoots.map((r) => markerOf(r)?.port).filter((x): x is number => !!x));
  let port = FIRST_GAME_PORT;
  while (used.has(port)) port++;
  if (m) writeFileSync(path.join(root, '.studio', 'layout.json'), JSON.stringify({ ...m, port }, null, 2) + '\n');
  return port;
}

export const listening = (port: number, host = '127.0.0.1') => new Promise<boolean>((resolve) => {
  const s = connect(port, host); const done = (v: boolean) => { s.destroy(); resolve(v); };
  s.once('connect', () => done(true)); s.once('error', () => done(false)); s.setTimeout(800, () => done(false));
});

export interface GameRow { id: string; name: string; root: string; port: number; open: boolean; unityVersion: string | null; url: string }
export async function listGames(projects: readonly ProjectConfig[]): Promise<GameRow[]> {
  const games = projects.filter((p) => p.layout);
  const roots = games.map((p) => p.layout!.root);
  return Promise.all(games.map(async (p) => {
    const port = portOf(p.layout!.root, roots.filter((r) => r !== p.layout!.root));
    return { id: p.id, name: p.name, root: p.layout!.root, port, open: await listening(port), unityVersion: p.engineVersion ?? null, url: `http://127.0.0.1:${port}/studio/` };
  }));
}

/** Start the game's own console in a minimised window (same way start-studio.cmd starts the hub). */
export function openGameConsole(install: string, root: string, port: number): void {
  const core = path.join(install, 'packages', 'core');
  if (process.platform === 'win32') {
    const line = `start "AI Studio ${port}" /min cmd /c "cd /d "${core}" && npx tsx src/cli/console.ts --root "${root}" --port ${port}"`;
    spawn('cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
  } else {
    spawn('npx', ['tsx', 'src/cli/console.ts', '--root', root, '--port', String(port)], { cwd: core, detached: true, stdio: 'ignore' }).unref();
  }
}

/** ROOT/.studio/start.cmd: double-click to open this game's console (and Paperclip when it is not running). */
export function startScript(install: string, name: string, port: number): string {
  const core = path.join(install, 'packages', 'core');
  return [
    '@echo off',
    `rem AI Studio console for ${name.replace(/[%^&|<>]/g, '')} only (port ${port}). The studio install is at ${install}.`,
    `powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"`,
    'if errorlevel 1 (',
    '  echo Starting Paperclip...',
    `  start "Paperclip" /min cmd /c "cd /d ""${install}"" && npx --yes --registry https://registry.npmjs.org paperclipai@2026.1207.0 run"`,
    '  timeout /t 12 /nobreak >nul',
    ')',
    `powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"`,
    'if errorlevel 1 (',
    `  start "AI Studio ${port}" /min cmd /c "cd /d ""${core}"" && npx tsx src/cli/console.ts --root ""%~dp0.."" --port ${port}"`,
    '  timeout /t 7 /nobreak >nul',
    ')',
    `start "" "http://127.0.0.1:${port}/studio/"`,
    '',
  ].join('\r\n');
}

export type StepStatus = 'done' | 'todo' | 'warn';
export interface SetupStep { id: 'layout' | 'unity' | 'mcp' | 'input' | 'check'; title: string; status: StepStatus; detail: string }
/** The five setup steps of a game, read from disk (cheap; the full preflight is the Check step). */
export function setupSteps(p: ProjectConfig, brief: Brief, mcp: { ok: boolean }[], lastCheck: { ok: boolean; at: string } | null): SetupStep[] {
  if (!p.layout) return [];
  const l = layoutPaths(p.layout);
  const missing = layoutDirs(p.layout).filter((d) => !existsSync(path.join(l.root, d)));
  const unityMade = !!l.unity && existsSync(path.join(l.unity, 'ProjectSettings', 'ProjectVersion.txt'));
  const input = checkInput(brief);
  const missingInput = input.missing.filter((i) => i.level === 'error');
  const up = mcp.filter((m) => m.ok).length;
  return [
    { id: 'layout', title: 'ROOT folders and Project repo', status: existsSync(l.marker) && !missing.length && existsSync(path.join(l.project, '.git')) ? 'done' : 'todo', detail: missing.length ? 'missing: ' + missing.join(', ') : l.root },
    { id: 'unity', title: 'Unity project (made by the editor)', status: unityMade ? 'done' : 'todo', detail: unityMade ? l.unity! : 'not created yet' },
    { id: 'mcp', title: 'MCP servers', status: !mcp.length ? 'done' : up === mcp.length ? 'done' : 'warn', detail: mcp.length ? `${up} of ${mcp.length} running` : 'none configured' },
    { id: 'input', title: 'Master Brief and GDD', status: missingInput.length ? 'todo' : 'done', detail: missingInput.length ? missingInput.map((i) => i.title).join(', ') + ' missing' : 'all required sections present' },
    { id: 'check', title: 'Check (preflight)', status: lastCheck?.ok ? 'done' : 'todo', detail: lastCheck ? (lastCheck.ok ? 'READY' : 'blocked') + ' at ' + lastCheck.at : 'not run yet' },
  ];
}

export const folderGuide = () => LAYOUT_GUIDE;

/** Files under ROOT/Reports, newest first (relative paths). */
export function reportFiles(dir: string, max = 400): { path: string; bytes: number; at: string }[] {
  const out: { path: string; bytes: number; at: string }[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 4 || !existsSync(d)) return;
    for (const n of readdirSync(d)) {
      const abs = path.join(d, n); const st = statSync(abs);
      if (st.isDirectory()) walk(abs, depth + 1);
      else if (/\.(md|jsonl|json|txt|log)$/i.test(n)) out.push({ path: path.relative(dir, abs).split(path.sep).join('/'), bytes: st.size, at: st.mtime.toISOString() });
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, max);
}
/** One report file, only inside the Reports folder, text only, at most 1 MB. */
export function readReportFile(dir: string, rel: string): string {
  const abs = path.resolve(dir, rel);
  const back = path.relative(path.resolve(dir), abs);
  if (!rel || back.startsWith('..') || path.isAbsolute(back) || !/\.(md|jsonl|json|txt|log)$/i.test(abs)) throw Error('not a report file');
  if (!existsSync(abs)) throw Error('no such report');
  if (statSync(abs).size > 1024 * 1024) return readFileSync(abs, 'utf8').slice(-1024 * 1024);
  return readFileSync(abs, 'utf8');
}

export interface GameSummary { state: 'not started' | 'running' | 'paused' | 'auto-paused' | 'finished'; phase: number; planned: number; merged: number; busy: string | null; last: string | null; autoPaused: string | null; setupDone: number; setupTotal: number; blockedBy: string | null }
/** What the hub shows for a game without opening it: read from the game's flow files and its folders (no network). */
export function gameSummary(p: ProjectConfig, vars: PathVars): GameSummary {
  const dir = flowDirOf(p, vars.PROJECTS);
  const json = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as T; } catch { return d; } };
  const s = json<{ phase?: number; finished?: boolean; busy?: string; log?: string[]; autoPaused?: string; tasks?: Record<string, { merged?: string }>; issued?: Record<string, string> }>('state.json', {});
  const c = json<{ running?: boolean }>('control.json', {});
  const steps = setupSteps(p, readBrief(dir, p), [], null).filter((x) => x.id !== 'check' && x.id !== 'mcp');
  const todo = steps.find((x) => x.status !== 'done');
  const started = existsSync(path.join(dir, 'state.json'));
  return {
    state: s.finished ? 'finished' : s.autoPaused ? 'auto-paused' : c.running ? 'running' : started ? 'paused' : 'not started',
    phase: s.phase ?? 0, planned: Object.keys(s.issued ?? {}).length, merged: Object.values(s.tasks ?? {}).filter((t) => t.merged).length,
    busy: s.busy ?? null, last: s.log?.at(-1) ?? null, autoPaused: s.autoPaused ?? null,
    setupDone: steps.filter((x) => x.status === 'done').length, setupTotal: steps.length, blockedBy: todo ? todo.title + ': ' + todo.detail : null,
  };
}
