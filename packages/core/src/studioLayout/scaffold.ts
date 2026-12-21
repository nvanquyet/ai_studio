import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import type { StudioConfig, McpServer } from '../config.js';
import { realGit } from '../gate/git.js';
import { LAYOUT_GUIDE, layoutDirs, layoutPaths, unityDirName, type ProjectLayout } from '../layout.js';
import { isInside } from '../pathGuard.js';
import { localProjectFile, ROOT_NAME, type PathVars } from '../paths.js';
import { portOf, startScript } from '../console/games.js';
import { setReportDir, writeStepReport } from '../ops/changeReport.js';
import { mcpJson, presetServers, MCP_PRESETS } from './mcp.js';

/**
 * Step 1 of flow v2 ("init"): build a game's ROOT from nothing, or complete one the owner prepared.
 *   ROOT/Project (git repo: .claude, skills, docs, design, tools), Modeling, UI-UX, Screenshots, Reports, .studio
 * Rules: never overwrite a file that exists (only missing files are added), never create anything outside the standard tree,
 * write the project config into ROOT/.studio (the studio install stays clean), and report every file created or kept.
 * The Unity project itself is made by step 2 (unity.ts) with the real Unity Editor, so it always imports.
 */
export const UNITY_PACKAGES: { id: string; label: string; on: boolean; note?: string }[] = [
  { id: 'com.unity.test-framework', label: 'Test Framework', on: true, note: 'EditMode/PlayMode tests (the QA gate)' },
  { id: 'com.unity.inputsystem', label: 'Input System', on: true },
  { id: 'com.unity.nuget.newtonsoft-json', label: 'Newtonsoft JSON', on: true, note: 'data files with the GDD numbers' },
  { id: 'com.unity.render-pipelines.universal', label: 'Universal RP', on: false, note: 'assign the pipeline asset in Graphics settings after setup' },
  { id: 'com.unity.cinemachine', label: 'Cinemachine', on: false },
  { id: 'com.unity.ai.navigation', label: 'AI Navigation', on: false },
  { id: MCP_PRESETS[0]!.unityPackage!, label: 'MCP for Unity (UnityMCP)', on: false, note: 'only if you use UnityMCP with the Editor you open yourself' },
];

export interface LayoutInitSpec {
  root: string;
  name: string;
  id?: string;
  unityVersion: string;
  baseBranch?: string;
  /** Unity package ids (or git URLs) step 2 installs. Default: the ones marked on in UNITY_PACKAGES. */
  packages?: string[];
  /** MCP preset ids (unity-mcp, blender-mcp) and/or custom servers. */
  mcp?: (string | McpServer)[];
  brief?: string; gdd?: string; reference?: string;
  /** The GDD file as the client gave it (pdf, docx, md): copied to design/gdd/ next to GDD.md (its text). */
  gddSource?: string;
  /** .unitypackage / .tgz files to import into the Unity project in step 2 (copied to ROOT/.studio/imports). */
  imports?: string[];
  profile?: string;
  folders?: Partial<Pick<ProjectLayout, 'project' | 'modeling' | 'uiux' | 'screenshots' | 'reports'>>;
}
export interface LayoutContext {
  /** <install>/config */
  configDir: string;
  studio: StudioConfig;
  vars: PathVars;
  /** Persist workspace root <name> = dir in data/roots.yaml and return the new vars. */
  saveRoot: (name: string, dir: string) => PathVars;
}
export interface LayoutInitResult { id: string; root: string; repo: string; unity: string; configFile: string; created: string[]; kept: string[]; lines: string[]; report: string }
export interface LayoutMarker { version: 1; id: string; name: string; project: string; unity: string; modeling: string; uiux: string; screenshots: string; reports: string; unityVersion: string; packages: string[]; createdAt: string; port?: number; imports?: string[] }

const VERSION_RE = /^\d{4}\.\d+\.\d+[abfp]\d+$/;
export const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 32).replace(/-+$/, '');
/** C# identifier for the game's namespace: "Gem Dig 2" -> GemDig2. */
export const namespaceOf = (name: string) => { const s = name.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(''); return /^[A-Za-z]/.test(s) ? s : 'Game' + s; };

/** {{KEY}} substitution for template text and __KEY__ in template file names. Pure. */
export function render(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k: string) => vars[k] ?? m);
}
export function renderName(rel: string, vars: Record<string, string>): string {
  return rel.replace(/__([A-Z]+)__/g, (m, k: string) => vars[k] ?? m).replace(/(^|[\\/])_gitignore$/, '$1.gitignore');
}
function walk(dir: string, base = dir, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) { const f = path.join(dir, n); if (statSync(f).isDirectory()) walk(f, base, out); else out.push(path.relative(base, f)); }
  return out;
}
export const templatesDir = (configDir: string) => path.join(configDir, 'templates', 'layout');

/** Copy one template tree into `dest`, rendering text; only missing files unless `overwrite`. */
export function renderTree(src: string, dest: string, vars: Record<string, string>, created: string[], kept: string[], opts: { overwrite?: (rel: string) => boolean; skip?: (rel: string) => boolean; label?: string } = {}) {
  for (const rel of walk(src)) {
    const out = renderName(rel, vars);
    if (opts.skip?.(out)) continue;
    const file = path.join(dest, out);
    const shown = path.join(opts.label ?? '', out);
    if (existsSync(file) && !opts.overwrite?.(out)) { kept.push(shown); continue; }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, render(readFileSync(path.join(src, rel), 'utf8'), vars));
    created.push(shown);
  }
}

export function initLayout(spec: LayoutInitSpec, ctx: LayoutContext): LayoutInitResult {
  const name = spec.name?.trim();
  if (!name) throw Error('Game name is required.');
  const id = spec.id?.trim() || slugOf(name);
  if (!ROOT_NAME.test(id)) throw Error('Project id: 2-32 characters, lowercase letters, digits and dashes, starting with a letter.');
  if (!VERSION_RE.test(spec.unityVersion ?? '')) throw Error('Unity version must be an exact editor version, e.g. 6000.3.23f1 (the folder name in Unity Hub).');
  if (!spec.root || !path.isAbsolute(spec.root)) throw Error('ROOT must be an absolute folder path, e.g. D:\\Games\\GemDig2.');
  const root = path.resolve(spec.root);
  for (const p of [ctx.vars.STUDIO_ROOT, ctx.vars.DATA]) if (isInside(p, root)) throw Error(`ROOT cannot be inside the studio's own files (${p}). The studio may live inside ROOT, not the other way round.`);
  if (ctx.vars.roots[id] && path.resolve(ctx.vars.roots[id]!) !== root) throw Error(`Workspace root "${id}" already points at ${ctx.vars.roots[id]}: pick another id.`);
  const markerFile = path.join(root, '.studio', 'layout.json');
  const prior = existsSync(markerFile) ? JSON.parse(readFileSync(markerFile, 'utf8')) as LayoutMarker : null;
  if (prior && prior.id !== id) throw Error(`${root} already holds game "${prior.id}".`);

  const f = { project: 'Project', modeling: 'Modeling', uiux: 'UI-UX', screenshots: 'Screenshots', reports: 'Reports', ...(prior ?? {}), ...spec.folders };
  const projectDir = path.join(root, f.project);
  if (existsSync(projectDir) && readdirSync(projectDir).length && !existsSync(path.join(projectDir, '.git'))) {
    throw Error(`${projectDir} has files but is not a git repository. The studio never adopts loose files: run "git init" and commit them there, or empty the folder.`);
  }
  // Keep a Unity folder the owner already put in Project/, else UNITY_PROJECT_<NAME>.
  const existingUnity = existsSync(projectDir) ? readdirSync(projectDir).find((n) => /^unity_project_/i.test(n) && statSync(path.join(projectDir, n)).isDirectory()) : undefined;
  const unity = prior?.unity ?? existingUnity ?? unityDirName(name);
  const layout: ProjectLayout = { root, project: f.project, unity, modeling: f.modeling, uiux: f.uiux, screenshots: f.screenshots, reports: f.reports };
  const lp = layoutPaths(layout);
  const base = spec.baseBranch?.trim() || 'main';
  const packages = spec.packages ?? prior?.packages ?? UNITY_PACKAGES.filter((p) => p.on).map((p) => p.id);
  const mcp: McpServer[] = [...presetServers((spec.mcp ?? []).filter((m): m is string => typeof m === 'string')), ...(spec.mcp ?? []).filter((m): m is McpServer => typeof m !== 'string')];
  const profile = spec.profile ?? 'build';
  if (!(profile in ctx.studio.profiles)) throw Error(`Unknown profile "${profile}".`);
  const departments = ctx.studio.profiles[profile]!;

  const created: string[] = []; const kept: string[] = []; const lines: string[] = [];
  for (const d of layoutDirs(layout)) { const abs = path.join(root, d); if (!existsSync(abs)) { mkdirSync(abs, { recursive: true }); created.push(d + path.sep); } }

  const S = path.sep;
  const test = 'node tools/studio-unity.mjs test', playthrough = 'node tools/studio-unity.mjs playthrough';
  const vars: Record<string, string> = {
    NAME: name, NAME_CS: name.replace(/["\\]/g, ''), ID: id, NAMESPACE: namespaceOf(name), UNITY: unity, UNITY_VERSION: spec.unityVersion, BASE: base,
    TEST: test, PLAYTHROUGH: playthrough, PROJECT: f.project, MODELING: f.modeling, UIUX: f.uiux, SCREENSHOTS: f.screenshots, REPORTS: f.reports,
  };
  const t = templatesDir(ctx.configDir);
  const given = { 'design/MASTER_BRIEF.md': spec.brief, 'design/gdd/GDD.md': spec.gdd, 'design/REFERENCE.md': spec.reference };
  renderTree(path.join(t, 'project'), projectDir, vars, created, kept, { label: f.project, skip: (rel) => !!given[rel.replace(/\\/g, '/') as keyof typeof given]?.trim() });
  for (const [rel, text] of Object.entries(given)) {
    if (!text?.trim()) continue;
    const file = path.join(projectDir, rel);
    if (existsSync(file)) { kept.push(path.join(f.project, rel)); continue; }
    mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text.trim() + '\n'); created.push(path.join(f.project, rel));
  }
  if (spec.gddSource) {
    const dest = path.join(projectDir, 'design', 'gdd', path.basename(spec.gddSource));
    if (!existsSync(dest) && path.resolve(spec.gddSource) !== dest) { mkdirSync(path.dirname(dest), { recursive: true }); cpSync(spec.gddSource, dest); created.push(path.join(f.project, 'design', 'gdd', path.basename(dest))); }
  }
  const imported = addImports(root, spec.imports ?? [], created);
  // Root folders keep their own names: map the template's default folder names to the chosen ones.
  const rootTpl = path.join(t, 'root');
  for (const [tplName, real] of [['Modeling', f.modeling], ['UI-UX', f.uiux], ['Screenshots', f.screenshots], ['Reports', f.reports]] as const) {
    renderTree(path.join(rootTpl, tplName), path.join(root, real), vars, created, kept, { label: real });
  }
  const write = (rel: string, text: string) => {
    const file = path.join(projectDir, rel);
    if (existsSync(file)) { kept.push(path.join(f.project, rel)); return; }
    mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); created.push(path.join(f.project, rel));
  };
  if (mcp.length) write('.mcp.json', mcpJson(mcp));
  write('.claude/settings.json', JSON.stringify({ permissions: { deny: ['Read(./.env)', 'Read(./**/*.key)', 'Bash(git push:*)', 'Bash(git checkout ' + base + ')'] } }, null, 2) + '\n');
  copyRoleAgents(path.join(ctx.configDir, '..'), departments, projectDir, created, kept, f.project);
  copySkills(path.join(ctx.configDir, '..'), departments, projectDir, created, kept, f.project);
  write('codegraph.json', JSON.stringify({ include: [unity + '/Assets/**/*.cs'], exclude: ['**/Library/**', '**/Temp/**', '**/.git/**'] }, null, 2) + '\n');

  const marker: LayoutMarker = {
    imports: [...new Set([...(prior?.imports ?? []), ...imported])], version: 1, id, name, project: f.project, unity, modeling: f.modeling, uiux: f.uiux, screenshots: f.screenshots, reports: f.reports, unityVersion: spec.unityVersion, packages, createdAt: prior?.createdAt ?? new Date().toISOString() };
  // Each game has its own console port (one console per game; several can run side by side).
  marker.port = prior?.port ?? portOf(root, Object.values(ctx.vars.roots).filter((r) => path.resolve(r) !== root));
  mkdirSync(path.dirname(markerFile), { recursive: true });
  writeFileSync(markerFile, JSON.stringify(marker, null, 2) + '\n');
  const starter = path.join(root, '.studio', 'start.cmd');
  writeFileSync(starter, startScript(path.resolve(ctx.configDir, '..'), name, marker.port));

  if (!existsSync(path.join(projectDir, '.git'))) { realGit(projectDir, ['init', '-q', '-b', base]); lines.push(`git repo initialised (${base})`); }
  realGit(projectDir, ['add', '-A']);
  if (realGit(projectDir, ['status', '--porcelain'])) {
    realGit(projectDir, ['-c', 'user.name=AI Studio', '-c', 'user.email=studio@localhost.invalid', 'commit', '-q', '-m', 'chore: studio layout for ' + name]);
    lines.push('committed the scaffold on ' + realGit(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']));
  }

  const v2 = ctx.saveRoot(id, root);
  const R = '${ROOT:' + id + '}';
  const yaml = {
    version: 1, id, name, repo: R + S + f.project, mode: 'managed', engine: 'unity', engineVersion: spec.unityVersion, baseBranch: base, profile,
    layout: { root: R, project: f.project, unity, modeling: f.modeling, uiux: f.uiux, screenshots: f.screenshots, reports: f.reports },
    mcp, build: {}, test: { command: test },
    milestone: { name: 'M1 Playable core', playthrough: { command: playthrough }, shots: { dir: '..' + S + f.screenshots + S + 'playthrough', min: 1 }, everyMinutes: 180, maxFocus: 6 },
    flow: {
      codePaths: [unity + '/Assets/**'], excludePaths: [unity + '/Assets/_Studio/**'], testPaths: [unity + '/**'],
      l2Paths: [unity + '/ProjectSettings/**', unity + '/Packages/**', 'design/gdd/**'],
      brief: 'design/MASTER_BRIEF.md', gdd: 'design/gdd/GDD.md', reference: 'design/REFERENCE.md', inputCheck: 'strict',
    },
    assetTools: ['blender'],
  };
  const configFile = localProjectFile(v2, id);
  mkdirSync(path.dirname(configFile), { recursive: true });
  if (existsSync(configFile)) kept.push(path.relative(root, configFile));
  else { writeFileSync(configFile, '# Studio-layout game config (flow v2). Paths use ${ROOT:' + id + '} = this ROOT on each machine (data/roots.yaml).\n' + stringify(yaml)); created.push(path.relative(root, configFile)); }

  setReportDir(id, lp.reports);
  lines.unshift(`ROOT ${root}: ${created.length} created, ${kept.length} kept (never overwritten)`);
  lines.push(`workspace root "${id}" = ${root} (data/roots.yaml)`, `config: ${configFile}`, `next: Unity project (pnpm layout unity ${id}), then MCP and Check`);
  const report = writeStepReport(ctx.vars.DATA, id, 'setup', `Layout created for ${name}`, [
    `ROOT: ${root}`, `Repo: ${projectDir} (base branch ${base})`, `Unity folder: ${f.project}/${unity} (made in step 2 by Unity ${spec.unityVersion})`,
    `Profile: ${profile} (${departments.join(', ')})`, `Packages for step 2: ${packages.join(', ')}`, `MCP: ${mcp.map((m) => m.name).join(', ') || 'none'}`, '',
    '## Folders', ...LAYOUT_GUIDE.map((g) => `- ${g.path} (${g.owner}): ${g.purpose}`), '',
    `## Created (${created.length})`, ...created.map((c) => '- ' + c), '', `## Kept as they were (${kept.length})`, ...kept.map((c) => '- ' + c),
  ].join('\n'), { area: 'project', actor: 'AI Studio (layout init)', details: lines.slice(0, 3) });
  return { id, root, repo: projectDir, unity: path.join(projectDir, unity), configFile, created, kept, lines, report };
}

/** Role prompts of the profile's departments as Claude Code subagents: .claude/agents/<role>.md with a description line. */
function copyRoleAgents(install: string, departments: string[], projectDir: string, created: string[], kept: string[], label: string) {
  for (const dept of departments) {
    const dir = path.join(install, 'agents', dept);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((n) => n.endsWith('.md'))) {
      const out = path.join(projectDir, '.claude', 'agents', file);
      const shown = path.join(label, '.claude', 'agents', file);
      if (existsSync(out)) { kept.push(shown); continue; }
      const text = readFileSync(path.join(dir, file), 'utf8');
      const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
      const body = m ? m[2]! : text;
      const title = /title:\s*(.+)/.exec(m?.[1] ?? '')?.[1]?.trim() ?? file.replace(/\.md$/, '');
      const mission = /## Mission\s+([^\n]+)/.exec(body)?.[1]?.split(/(?<=\.)\s/)[0] ?? title;
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, `---\nname: ${file.replace(/\.md$/, '')}\ndescription: ${title} (${dept}). ${mission.replace(/\n/g, ' ')}\n---\n${body}`);
      created.push(shown);
    }
  }
}

/** The profile's department skills (pinned in the studio's skills/SKILLS-LOCK.yaml) into Project/skills/<department>/. */
function copySkills(install: string, departments: string[], projectDir: string, created: string[], kept: string[], label: string) {
  const index: string[] = ['# Skills', '', 'Copied from AI Studio (pinned in its skills/SKILLS-LOCK.yaml). One folder per department; each skill has a SKILL.md.', ''];
  for (const dept of departments) {
    const src = path.join(install, 'skills', dept);
    if (!existsSync(src)) continue;
    const skills = readdirSync(src).filter((n) => statSync(path.join(src, n)).isDirectory());
    if (!skills.length) continue;
    index.push(`## ${dept}`, ...skills.map((s) => `- ${s}/`), '');
    const dest = path.join(projectDir, 'skills', dept);
    if (existsSync(dest)) { kept.push(path.join(label, 'skills', dept) + path.sep); continue; }
    cpSync(src, dest, { recursive: true });
    created.push(path.join(label, 'skills', dept) + path.sep + ` (${skills.length} skills)`);
  }
  const readme = path.join(projectDir, 'skills', 'README.md');
  if (!existsSync(readme)) { mkdirSync(path.dirname(readme), { recursive: true }); writeFileSync(readme, index.join('\n') + '\n'); created.push(path.join(label, 'skills', 'README.md')); }
}

export const IMPORT_EXTS = ['.unitypackage', '.tgz'];
/** Copy Unity packages into ROOT/.studio/imports (outside git: they can be large). Returns the file names. */
export function addImports(root: string, files: readonly string[], created: string[] = []): string[] {
  const dir = path.join(root, '.studio', 'imports');
  const names: string[] = [];
  for (const f of files) {
    const abs = path.resolve(f);
    if (!IMPORT_EXTS.some((e) => abs.toLowerCase().endsWith(e))) throw Error(`${path.basename(abs)}: only ${IMPORT_EXTS.join(' / ')} can be imported`);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw Error(`not found: ${abs}`);
    mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, path.basename(abs));
    if (!existsSync(dest) || statSync(dest).size !== statSync(abs).size) { cpSync(abs, dest); created.push(path.join('.studio', 'imports', path.basename(abs))); }
    names.push(path.basename(abs));
  }
  return names;
}
/** Record more imports on an existing game (the next Unity step imports them). */
export function addGameImports(root: string, files: readonly string[]): string[] {
  const markerFile = path.join(root, '.studio', 'layout.json');
  const m = JSON.parse(readFileSync(markerFile, 'utf8')) as LayoutMarker;
  const names = addImports(root, files);
  m.imports = [...new Set([...(m.imports ?? []), ...names])];
  writeFileSync(markerFile, JSON.stringify(m, null, 2) + '\n');
  return m.imports;
}
