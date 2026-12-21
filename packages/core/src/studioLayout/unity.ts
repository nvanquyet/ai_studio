import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProjectConfig } from '../config.js';
import { realGit } from '../gate/git.js';
import { layoutPaths } from '../layout.js';
import { writeStepReport } from '../ops/changeReport.js';
import { namespaceOf, renderTree, templatesDir, type LayoutMarker } from './scaffold.js';

/**
 * Step 2 of flow v2 ("unity"): the Unity project is created by the Unity Editor itself (-createProject), never faked from files,
 * so it always opens and imports. Then the studio's Unity tools go in, packages are installed through the Package Manager,
 * the tests run once, and the result is committed. Every command's output is kept in ROOT/Reports/setup/.
 */
export interface Cmd { label: string; args: string[] }
export interface RunResult { code: number; out: string }
export type Runner = (cmd: string, args: string[], cwd: string) => Promise<RunResult>;

/** The node commands of the step, in order. Pure. */
export function unityCommands(version: string, packages: readonly string[], imports: readonly string[] = []): Cmd[] {
  const tool = 'tools/studio-unity.mjs';
  // .tgz = a UPM package (added to the manifest as file:...); .unitypackage = assets imported with -importPackage. All headless.
  const tgz = imports.filter((f) => f.toLowerCase().endsWith('.tgz')).map((f) => 'file:' + f.replace(/\\/g, '/'));
  const legacy = imports.filter((f) => f.toLowerCase().endsWith('.unitypackage'));
  return [
    { label: 'Create the Unity project (Unity -createProject, no window)', args: [tool, 'create', '--version', version] },
    { label: 'Studio setup: folders, Main scene, Build Settings, packages', args: [tool, 'setup', '--packages', [...packages, ...tgz].join(';')] },
    ...(legacy.length ? [{ label: `Import ${legacy.length} Unity package(s)`, args: [tool, 'import', '--files', legacy.join(';')] }] : []),
    { label: 'EditMode tests (proves the project compiles and imports)', args: [tool, 'test'] },
  ];
}

/** Unity editors installed through Unity Hub on this machine (version -> executable). */
export function installedEditors(env: NodeJS.ProcessEnv = process.env): { version: string; path: string }[] {
  const hubs: string[] = [];
  if (process.platform === 'win32') {
    hubs.push(path.join(env.ProgramFiles ?? 'C:\\Program Files', 'Unity', 'Hub', 'Editor'));
    try { const s = JSON.parse(readFileSync(path.join(env.APPDATA ?? '', 'UnityHub', 'secondaryInstallPath.json'), 'utf8')); if (typeof s === 'string' && s) hubs.push(s); } catch { /* none */ }
  } else if (process.platform === 'darwin') hubs.push('/Applications/Unity/Hub/Editor');
  else hubs.push(path.join(os.homedir(), 'Unity', 'Hub', 'Editor'));
  const exe = (dir: string) => process.platform === 'win32' ? path.join(dir, 'Editor', 'Unity.exe') : process.platform === 'darwin' ? path.join(dir, 'Unity.app', 'Contents', 'MacOS', 'Unity') : path.join(dir, 'Editor', 'Unity');
  const out = new Map<string, string>();
  for (const h of hubs) {
    if (!existsSync(h)) continue;
    for (const v of readdirSync(h)) { const p = exe(path.join(h, v)); if (existsSync(p) && !out.has(v)) out.set(v, p); }
  }
  if (env.UNITY_EDITOR && existsSync(env.UNITY_EDITOR)) out.set('UNITY_EDITOR', env.UNITY_EDITOR);
  return [...out].map(([version, p]) => ({ version, path: p })).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
}

export const nodeRunner: Runner = (cmd, args, cwd) => new Promise((resolve) => {
  const child = spawn(cmd, args, { cwd, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('error', (e) => resolve({ code: 99, out: out + String(e) }));
  child.on('close', (code) => resolve({ code: code ?? 99, out }));
});

export interface UnitySetupResult { ok: boolean; lines: string[]; report: string }

/** Copy the studio's Unity files: _Studio/** always (the studio owns them), _Project/** only where missing. */
export function installUnityTemplates(configDir: string, p: ProjectConfig): { created: string[]; kept: string[] } {
  const l = layoutPaths(p.layout!);
  const created: string[] = [], kept: string[] = [];
  const vars = { NAME: p.name, NAME_CS: p.name.replace(/["\\]/g, ''), NAMESPACE: namespaceOf(p.name), UNITY: p.layout!.unity!, UNITY_VERSION: p.engineVersion ?? '' };
  renderTree(path.join(templatesDir(configDir), 'unity'), l.unity!, vars, created, kept, {
    label: p.layout!.unity!, overwrite: (rel) => rel.replace(/\\/g, '/').startsWith('Assets/_Studio/'),
  });
  return { created, kept };
}

export async function setupUnity(p: ProjectConfig, o: { configDir: string; dataDir: string; run?: Runner; onLine?: (line: string) => void }): Promise<UnitySetupResult> {
  if (!p.layout?.unity) throw Error(`${p.id} is not a studio-layout Unity game (no layout.unity).`);
  if (!p.engineVersion) throw Error('engineVersion is missing in the project config.');
  const l = layoutPaths(p.layout);
  const marker = JSON.parse(readFileSync(l.marker, 'utf8')) as LayoutMarker;
  const run = o.run ?? nodeRunner;
  const lines: string[] = []; const body: string[] = [`Unity ${p.engineVersion} - ${l.unity}`, ''];
  const say = (s: string) => { lines.push(s); o.onLine?.(s); };
  if (realGit(l.project, ['status', '--porcelain'])) throw Error(`${l.project} has uncommitted changes: commit or stash them first, so the setup commit holds only the Unity project.`);
  // The runner script must exist in the repo (it is part of the layout); restore it if someone deleted it.
  const tool = path.join(l.project, 'tools', 'studio-unity.mjs');
  if (!existsSync(tool)) throw Error(`${tool} is missing: run the layout init again (it only adds missing files).`);
  const imports = (marker.imports ?? []).map((n) => path.join(l.studio, 'imports', n)).filter((f) => existsSync(f));
  const cmds = unityCommands(p.engineVersion, marker.packages, imports);
  let ok = true;
  for (const [i, c] of cmds.entries()) {
    if (i === 1) {
      const t = installUnityTemplates(o.configDir, p);
      say(`studio Unity files: ${t.created.length} written, ${t.kept.length} kept`);
      body.push('## Studio Unity files', ...t.created.map((x) => '- ' + x), ...t.kept.map((x) => '- (kept) ' + x), '');
    }
    say(`${i + 1}/${cmds.length} ${c.label}...`);
    const r = await run(process.execPath, c.args, l.project);
    body.push(`## ${i + 1}. ${c.label}`, '`node ' + c.args.join(' ') + '` -> exit ' + r.code, '```', r.out.trim().slice(-6000), '```', '');
    if (r.code !== 0) { ok = false; say(`FAILED (exit ${r.code}): ${r.out.trim().split(/\r?\n/).slice(-3).join(' | ')}`); break; }
    say('ok');
  }
  if (ok) {
    realGit(l.project, ['add', '-A']);
    if (realGit(l.project, ['status', '--porcelain'])) {
      realGit(l.project, ['-c', 'user.name=AI Studio', '-c', 'user.email=studio@localhost.invalid', 'commit', '-q', '-m', `chore: Unity ${p.engineVersion} project ${p.layout.unity} (created by the Unity Editor, studio tools, packages)`]);
      say('committed the Unity project');
    }
    const tracked = realGit(l.project, ['ls-files', '--', p.layout.unity + '/Library']).trim();
    if (tracked) { ok = false; say('Library/ is tracked by git: fix .gitignore before going on'); }
  }
  const report = writeStepReport(o.dataDir, p.id, 'setup', ok ? `Unity project ready (${p.engineVersion})` : 'Unity project setup FAILED', body.join('\n'),
    { area: 'project', actor: 'AI Studio (unity setup)', details: lines.slice(-3) });
  return { ok, lines, report };
}
