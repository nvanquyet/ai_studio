import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { startConsole, type PaperclipApi } from '../src/index.js';
import { loadConfig } from '../src/loader.js';
import { pathVarsFor, saveRoot } from '../src/paths.js';
import { addGameImports, initLayout } from '../src/studioLayout/scaffold.js';
import { unityCommands } from '../src/studioLayout/unity.js';
import { documentText, listDir, saveUpload } from '../src/console/files.js';
import { control, instance } from '../src/agency/state.js';
import { setReportDir } from '../src/ops/changeReport.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studio-inputs-'));
const configDir = path.join(tmp, 'studio', 'config');
cpSync(path.resolve(here, '../../../config'), configDir, { recursive: true });
afterAll(() => { setReportDir('input-game', null); rmSync(tmp, { recursive: true, force: true }); });

describe('game inputs: files, GDD, Unity packages', () => {
  it('lists folders and only the asked file types', () => {
    const d = path.join(tmp, 'pick'); mkdirSync(path.join(d, 'sub'), { recursive: true });
    writeFileSync(path.join(d, 'a.unitypackage'), 'x'); writeFileSync(path.join(d, 'b.txt'), 'x');
    const l = listDir(d, ['.unitypackage']);
    expect(l.dirs).toEqual(['sub']);
    expect(l.files.map((f) => f.name)).toEqual(['a.unitypackage']);
    expect(l.parent).toBe(tmp);
    expect(() => listDir(path.join(d, 'missing'))).toThrow(/not a folder/);
  });

  it('stores uploads under DATA/uploads and refuses other types', async () => {
    const body = (s: string) => Object.assign(Readable.from([Buffer.from(s)]), { headers: {} }) as unknown as IncomingMessage;
    const r = await saveUpload(body('hello'), tmp, '..\\..\\evil name.md');
    expect(path.basename(r.path)).toBe('evil name.md');
    expect(r.path.startsWith(path.join(tmp, 'uploads'))).toBe(true);
    expect(readFileSync(r.path, 'utf8')).toBe('hello');
    await expect(saveUpload(body('x'), tmp, 'run.exe')).rejects.toThrow(/allowed/);
    await expect(saveUpload(body('0123456789'), tmp, 'big.md', 4)).rejects.toThrow(/too large/);
  });

  it('reads a Markdown GDD and refuses unknown formats', async () => {
    const f = path.join(tmp, 'gdd.md'); writeFileSync(f, '# Game\n## Core loop\nDig.');
    expect(await documentText(f)).toContain('## Core loop');
    const doc = path.join(tmp, 'gdd.doc'); writeFileSync(doc, 'x');
    await expect(documentText(doc)).rejects.toThrow(/docx/);
  });

  it('imports .unitypackage headless and adds .tgz as file: packages', () => {
    const cmds = unityCommands('6000.3.23f1', ['com.unity.inputsystem'], ['C:\\i\\Tools.unitypackage', 'C:\\i\\com.me.kit-1.0.0.tgz']);
    const setup = cmds.find((c) => c.args[1] === 'setup')!;
    expect(setup.args.at(-1)).toBe('com.unity.inputsystem;file:C:/i/com.me.kit-1.0.0.tgz');
    const imp = cmds.find((c) => c.args[1] === 'import')!;
    expect(imp.args).toEqual(['tools/studio-unity.mjs', 'import', '--files', 'C:\\i\\Tools.unitypackage']);
    expect(unityCommands('6000.3.23f1', []).some((c) => c.args[1] === 'import')).toBe(false);
  });

  it('a game keeps its GDD file and package list; more packages can be added later', () => {
    const v = pathVarsFor(configDir);
    const gdd = path.join(tmp, 'Design.md'); writeFileSync(gdd, '# GDD\n## Core loop\nDig.');
    const pkg = path.join(tmp, 'Kit.unitypackage'); writeFileSync(pkg, 'pkg');
    const r = initLayout({ root: path.join(tmp, 'InputGame'), name: 'Input Game', unityVersion: '6000.3.23f1', gdd: '# GDD', gddSource: gdd, imports: [pkg] },
      { configDir, studio: loadConfig(configDir, readdirSync).studio, vars: v, saveRoot: (n, d) => pathVarsFor(configDir, process.env, saveRoot(v.DATA, n, d)) });
    const marker = JSON.parse(readFileSync(path.join(r.root, '.studio', 'layout.json'), 'utf8'));
    expect(marker.imports).toEqual(['Kit.unitypackage']);
    expect(existsSync(path.join(r.root, '.studio', 'imports', 'Kit.unitypackage'))).toBe(true);
    expect(readdirSync(path.join(r.root, 'Project', 'design', 'gdd'))).toContain('Design.md');
    const more = path.join(tmp, 'com.me.kit-1.0.0.tgz'); writeFileSync(more, 'tgz');
    addGameImports(r.root, [more]);
    expect(JSON.parse(readFileSync(path.join(r.root, '.studio', 'layout.json'), 'utf8')).imports).toEqual(['Kit.unitypackage', 'com.me.kit-1.0.0.tgz']);
    expect(() => addGameImports(r.root, [gdd])).toThrow(/only/);
  }, 60_000);

  it('steers one card from the console: hold, release, unpark, instruction through the CTO', async () => {
    const api: PaperclipApi = { async request<T>(method: string, route: string) { if (method === 'GET' && route === '/companies') return [{ id: 'c', name: 'AI Game Studio' }] as T; return [] as T; } };
    const game = await startConsole({ api, configDir, homeDir: tmp, loginStates: async () => ({}), applyToAgents: async () => '', game: 'input-game' }, { port: 0, pollMs: 50 });
    try {
      const card = (b: Record<string, unknown>) => fetch(game.origin + '/studio-api/flow/card', { method: 'POST', headers: { origin: game.origin, 'x-console-token': game.token, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'input-game', ...b }) });
      expect((await card({ identifier: 'GAM-12', do: 'hold' })).status).toBe(200);
      expect((await card({ identifier: 'GAM-13', do: 'unpark' })).status).toBe(200);
      expect((await card({ identifier: 'GAM-12', do: 'note', text: 'Use the new tile size.' })).status).toBe(200);
      const p = loadConfig(configDir, readdirSync).projects.find((x) => x.id === 'input-game')!;
      let c = control(instance(pathVarsFor(configDir), p), p.id);
      expect(c.hold).toEqual(['GAM-12']);
      expect(c.unpark?.['GAM-13']).toBeGreaterThan(0);
      expect(c.messages.at(-1)?.text).toBe('About GAM-12 only: Use the new tile size.');
      expect((await card({ identifier: 'GAM-12', do: 'release' })).status).toBe(200);
      c = control(instance(pathVarsFor(configDir), p), p.id);
      expect(c.hold).toEqual([]);
      expect((await card({ identifier: 'not a card', do: 'hold' })).status).toBe(422);
      expect((await card({ identifier: 'GAM-12', do: 'delete' })).status).toBe(422);
    } finally { await game.close(); }
  }, 60_000);
});
