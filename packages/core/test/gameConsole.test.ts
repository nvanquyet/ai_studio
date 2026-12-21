import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { startConsole, type PaperclipApi } from '../src/index.js';
import { loadConfig } from '../src/loader.js';
import { pathVarsFor, saveRoot } from '../src/paths.js';
import { initLayout } from '../src/studioLayout/scaffold.js';
import { FIRST_GAME_PORT, markerOf, reportFiles, readReportFile } from '../src/console/games.js';
import { setReportDir } from '../src/ops/changeReport.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studio-games-'));
const configDir = path.join(tmp, 'studio', 'config');
cpSync(path.resolve(here, '../../../config'), configDir, { recursive: true });
const api: PaperclipApi = { async request<T>(method: string, route: string) { if (method === 'GET' && route === '/companies') return [{ id: 'c', name: 'AI Game Studio' }] as T; return [] as T; } };
const deps = { api, configDir, homeDir: tmp, loginStates: async () => ({}), applyToAgents: async () => '' };
afterAll(() => { setReportDir('game-one', null); setReportDir('game-two', null); rmSync(tmp, { recursive: true, force: true }); });

const make = (dir: string, name: string) => {
  const v = pathVarsFor(configDir);
  return initLayout({ root: path.join(tmp, dir), name, unityVersion: '6000.3.23f1' }, { configDir, studio: loadConfig(configDir, readdirSync).studio, vars: v, saveRoot: (n, d) => pathVarsFor(configDir, process.env, saveRoot(v.DATA, n, d)) });
};

describe('one console per game', () => {
  it('gives every game its own port and a start script', () => {
    const a = make('GameOne', 'Game One'); const b = make('GameTwo', 'Game Two');
    expect(markerOf(a.root)?.port).toBe(FIRST_GAME_PORT);
    expect(markerOf(b.root)?.port).toBe(FIRST_GAME_PORT + 1);
    const cmd = readFileSync(path.join(a.root, '.studio', 'start.cmd'), 'utf8');
    expect(cmd).toMatch(/--root ""%~dp0\.\.""/);
    expect(cmd).toMatch(new RegExp('--port ' + FIRST_GAME_PORT));
    // Re-running init keeps the port.
    expect(markerOf(make('GameOne', 'Game One').root)?.port).toBe(FIRST_GAME_PORT);
  }, 60_000);

  it('the hub lists the games; a game console shows only its game; the old console stays at /studio/legacy/', async () => {
    const hub = await startConsole(deps, { port: 0, pollMs: 50 });
    const game = await startConsole({ ...deps, game: 'game-one' }, { port: 0, pollMs: 50 });
    try {
      const j = async (c: typeof hub, p: string) => (await fetch(c.origin + '/studio-api' + p)).json();
      expect(await j(hub, '/app')).toMatchObject({ mode: 'hub', game: null });
      const games = (await j(hub, '/games')).games as { id: string; port: number; open: boolean }[];
      expect(games.map((g) => g.id).sort()).toEqual(['game-one', 'game-two']);
      expect(games.every((g) => typeof g.open === 'boolean')).toBe(true); // open = something listens on its port (may be a real console on this PC)
      const app = await j(game, '/app');
      expect(app).toMatchObject({ mode: 'game', game: { id: 'game-one', name: 'Game One' } });
      expect(app.game.layout.reports).toBe(path.join(tmp, 'GameOne', 'Reports'));
      const projects = await j(game, '/projects') as { id: string }[];
      expect(projects.map((p) => p.id)).toEqual(['game-one']);
      const setup = await j(game, '/game/setup');
      expect(setup.steps.map((s: { id: string }) => s.id)).toEqual(['layout', 'unity', 'mcp', 'input', 'check']);
      expect(setup.steps[0].status).toBe('done');
      expect(setup.steps[1].status).toBe('todo');
      const reports = await j(game, '/reports');
      expect(reports.files.some((f: { path: string }) => f.path.startsWith('setup/'))).toBe(true);
      expect((await fetch(game.origin + '/studio-api/reports?file=../../x.md')).status).toBe(404);
      const legacy = await fetch(hub.origin + '/studio/legacy/');
      expect(await legacy.text()).toMatch(/app\.js/);
      expect((await fetch(hub.origin + '/studio/legacy/app.js')).status).toBe(200);
      // The game console refuses to open other games; Start of a layout game is refused by the hub.
      expect((await fetch(game.origin + '/studio-api/games/game-two/open', { method: 'POST', headers: { origin: game.origin, 'x-console-token': game.token, 'content-type': 'application/json' }, body: '{}' })).status).toBe(409);
      const r = await fetch(hub.origin + '/studio-api/flow/start', { method: 'POST', headers: { origin: hub.origin, 'x-console-token': hub.token, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'game-one' }) });
      expect(r.status).toBe(422);
      expect((await r.json()).error).toMatch(/own console/);
    } finally { await hub.close(); await game.close(); }
  }, 60_000);

  it('serves the built app when present, with the token and mode', async () => {
    const app = path.resolve(here, '../src/console/web-app/index.html');
    if (!existsSync(app)) return;
    const game = await startConsole({ ...deps, game: 'game-one' }, { port: 0, pollMs: 50 });
    try {
      const html = await (await fetch(game.origin + '/studio/')).text();
      expect(html).toContain(game.token);
      expect(html).toContain('content="game"');
      const asset = /src="\/studio\/(assets\/[^"]+\.js)"/.exec(html)![1]!;
      expect((await fetch(game.origin + '/studio/' + asset)).status).toBe(200);
      expect((await fetch(game.origin + '/studio/assets/..%2f..%2fserver.ts')).status).toBe(404);
    } finally { await game.close(); }
  });

  it('reads only text files inside Reports', () => {
    const dir = path.join(tmp, 'GameOne', 'Reports');
    expect(reportFiles(dir).some((f) => f.path === 'CHANGES.md')).toBe(true);
    expect(() => readReportFile(dir, '../Project/CLAUDE.md')).toThrow();
    expect(readReportFile(dir, 'CHANGES.md')).toMatch(/Layout created/);
  });
});
