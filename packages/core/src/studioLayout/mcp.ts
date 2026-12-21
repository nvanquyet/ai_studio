import { spawn, spawnSync } from 'node:child_process';
import type { McpServer } from '../config.js';

/**
 * MCP servers a studio-layout game uses. The agents' CLIs read Project/.mcp.json and connect themselves; the console checks
 * that each server is reachable and can start the ones that need a process of their own (the Unity Editor for UnityMCP).
 */
export interface McpPreset extends McpServer { id: string; label: string; unityPackage?: string }

export const MCP_PRESETS: McpPreset[] = [
  {
    id: 'unity-mcp', label: 'UnityMCP (Editor bridge)', name: 'UnityMCP', url: 'http://localhost:8080/mcp', args: [],
    start: 'node tools/studio-unity.mjs open',
    unityPackage: 'https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity',
    note: 'The MCP for Unity package runs the server inside the Editor: "Start MCP" opens the Editor on the project; if the window shows the server stopped, press Start in Window > MCP for Unity. One Editor per project.',
  },
  {
    id: 'blender-mcp', label: 'Blender MCP', name: 'blender', command: 'uvx', args: ['blender-mcp'],
    note: 'Needs uv (uvx) and Blender running with the blender-mcp add-on enabled (it listens on port 9876). The agent CLI starts the uvx server itself.',
  },
];

export function presetServers(ids: readonly string[]): McpServer[] {
  return MCP_PRESETS.filter((p) => ids.includes(p.id)).map(({ name, url, command, args, start, note }) => ({ name, url, command, args, start, note }));
}

/** Project/.mcp.json (Claude Code format; Codex and Antigravity get the same list through Paperclip's adapter config). */
export function mcpJson(servers: readonly McpServer[]): string {
  return JSON.stringify({ mcpServers: Object.fromEntries(servers.map((m) => [m.name, m.url ? { type: 'http', url: m.url } : { command: m.command ?? '', args: m.args ?? [] }])) }, null, 2) + '\n';
}

export interface McpState { name: string; kind: 'http' | 'stdio'; ok: boolean; detail: string; canStart: boolean }
export interface McpIo { http(url: string): Promise<number | null>; which(cmd: string): boolean }

/** Is each server reachable (http: any HTTP answer) or startable (stdio: its command is installed)? */
export async function mcpStatus(servers: readonly McpServer[], io: McpIo = defaultMcpIo): Promise<McpState[]> {
  return Promise.all(servers.map(async (m): Promise<McpState> => {
    if (m.url) {
      const code = await io.http(m.url);
      return { name: m.name, kind: 'http', ok: code !== null, canStart: !!m.start, detail: code !== null ? `listening (${m.url} answered ${code})` : `not reachable at ${m.url}${m.start ? ' - press Start MCP' : ''}` };
    }
    const ok = !!m.command && io.which(m.command);
    return { name: m.name, kind: 'stdio', ok, canStart: false, detail: ok ? `${m.command} is installed; the agent CLI starts it` : `${m.command ?? '(no command)'} is not installed on this PC` };
  }));
}

/** Launch every server that has a `start` command, detached, from the repo. Returns one line per server. */
export function startMcp(servers: readonly McpServer[], cwd: string, launch: (cmd: string, cwd: string) => void = launchDetached): string[] {
  return servers.filter((m) => m.start).map((m) => { launch(m.start!, cwd); return `${m.name}: started "${m.start}"`; });
}

function launchDetached(cmd: string, cwd: string) {
  spawn(cmd, { cwd, shell: true, detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

export const defaultMcpIo: McpIo = {
  async http(url) {
    try { const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(2500) }); return r.status; } catch { return null; }
  },
  which: commandExists,
};

/** Is a command on PATH? (where on Windows, command -v elsewhere). */
export function commandExists(cmd: string): boolean {
  if (!/^[A-Za-z0-9._-]+$/.test(cmd)) return false;
  const r = process.platform === 'win32' ? spawnSync('where', [cmd], { windowsHide: true }) : spawnSync('sh', ['-c', `command -v ${cmd}`]);
  return r.status === 0;
}
