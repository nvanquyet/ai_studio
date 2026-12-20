import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { projectSchema, type ProjectConfig, type StudioConfig } from '../config.js';
import { isClean, realGit } from '../gate/git.js';
import { checkProject, isInside } from '../pathGuard.js';
import { localProjectFile, collapseVars, expandVars, ROOT_NAME, type PathVars } from '../paths.js';

/** What the "New project" wizard offers per engine. Versions are suggestions; the owner can type any. */
export interface EngineInfo {
  id: string; label: string; versions: string[]; codeRoot: string; testRoot: string;
  testCommand: (version: string) => string; mcps: McpPreset[]; gitignore: string[]; codegraphInclude: string[]; note: string;
}
export interface McpPreset { id: string; label: string; url?: string; command?: string; args?: string[]; note: string }

export const ENGINES: EngineInfo[] = [
  { id: 'unity', label: 'Unity', versions: ['6000.3 LTS', '6000.0 LTS', '2022.3 LTS'], codeRoot: 'Assets/', testRoot: 'Assets/Tests/EditMode/',
    testCommand: () => 'Unity -batchmode -nographics -runTests -testPlatform EditMode -projectPath . -logFile -',
    mcps: [{ id: 'unity-mcp', label: 'UnityMCP (Editor bridge)', url: 'http://localhost:8080/mcp', note: 'Needs the MCP for Unity package open in the Editor; one Editor per project.' }],
    gitignore: ['[Ll]ibrary/', '[Tt]emp/', '[Oo]bj/', '[Bb]uild/', '[Ll]ogs/', 'UserSettings/', '*.csproj', '*.sln'],
    codegraphInclude: ['Assets/**/*.cs'], note: 'The Unity project itself is created by the Unity Editor/Hub inside this repo; the studio prepares everything around it.' },
  { id: 'unreal', label: 'Unreal Engine', versions: ['5.6', '5.5', '5.4'], codeRoot: 'Source/', testRoot: 'Source/',
    testCommand: () => 'UnrealEditor-Cmd.exe <Project>.uproject -ExecCmds="Automation RunTests Project; Quit" -unattended -nullrhi',
    mcps: [], gitignore: ['Binaries/', 'DerivedDataCache/', 'Intermediate/', 'Saved/', '.vs/', '*.sln'],
    codegraphInclude: ['Source/**/*.{h,cpp,cs}'], note: 'No MCP preset is shipped: add the one you use in the MCP list below.' },
  { id: 'godot', label: 'Godot', versions: ['4.4', '4.3', '4.2'], codeRoot: 'scripts/', testRoot: 'tests/',
    testCommand: () => 'godot --headless -s res://addons/gdUnit4/bin/GdUnitCmdTool.gd -a res://tests',
    mcps: [], gitignore: ['.godot/', '*.translation', 'export_presets.cfg'],
    codegraphInclude: ['**/*.{gd,cs}'], note: 'No MCP preset is shipped: add the one you use in the MCP list below.' },
  { id: 'web', label: 'Web (Phaser / Vite)', versions: ['Node 24'], codeRoot: 'src/', testRoot: 'tests/',
    testCommand: () => 'npm test', mcps: [], gitignore: ['node_modules/', 'dist/'], codegraphInclude: ['src/**/*.{ts,js}'], note: 'Plain browser game.' },
  { id: 'none', label: 'Other / no engine', versions: [], codeRoot: 'src/', testRoot: 'tests/', testCommand: () => 'node --version', mcps: [], gitignore: [], codegraphInclude: ['**/*'], note: '' },
];

export interface NewProjectSpec {
  id: string; name: string; engine: string; engineVersion?: string; profile: string; brief?: string; reference?: string;
  /** pasted game design text, or the content of a file the owner picked; saved as design/gdd/00-imported.md */
  gddText?: string; gddName?: string;
  mcp: { name: string; url?: string; command?: string; args?: string[] }[];
  testCommand?: string;
  /** Workspace root (name from roots.yaml) to create the repo under. Default: ${PROJECTS}. */
  root?: string;
}
/** Same rule as the config schema's project id, so the wizard can never write a file the loader then refuses. */
const SLUG = /^[a-z][a-z0-9-]{1,31}$/;
const SLUG_MSG = 'Project id: 2-32 characters, lowercase letters, digits and dashes, starting with a letter.';

export interface NewProjectResult { configFile: string; repo: string; lines: string[] }

/** What a new or attached project needs to know about this machine. */
export interface ProjectFilesContext {
  configDir: string;
  studio: StudioConfig;
  vars: PathVars;
  /** Persist a new workspace root (roots.yaml) and return the updated vars. Only the attach flow uses it. */
  saveRoot?: (name: string, dir: string) => PathVars;
}

function assertProjectPaths(p: ProjectConfig, o: ProjectFilesContext): void {
  const problems = checkProject(p, o.studio, o.vars);
  if (problems.length) throw new Error(`path guard: ${problems.join('; ')}`);
}

/** Writes config/projects/<id>.yaml and the repo scaffold. Refuses an existing id. Pure disk work; Paperclip registration happens afterwards. */
export function createProjectFiles(spec: NewProjectSpec, o: ProjectFilesContext): NewProjectResult {
  if (!SLUG.test(spec.id)) throw new Error(SLUG_MSG);
  if (!spec.name.trim()) throw new Error('Project name is required.');
  const eng = ENGINES.find((e) => e.id === spec.engine);
  if (!eng) throw new Error(`Unknown engine "${spec.engine}".`);
  const configFile = localProjectFile(o.vars, spec.id);
  if (existsSync(path.join(o.configDir,'projects',spec.id + '.yaml')) || existsSync(configFile)) throw new Error(`Project "${spec.id}" already exists.`);
  const parent = spec.root ? o.vars.roots[spec.root] : o.vars.PROJECTS;
  if (!parent) throw new Error(`Unknown workspace root "${spec.root}".`);
  const repo = path.join(parent, spec.id);
  assertProjectPaths(projectSchema.parse({ version: 1, id: spec.id, name: spec.name, repo, engine: spec.engine, test: { command: 'x' } }), o);
  if (existsSync(repo) && readdirSync(repo).length) throw new Error(`Folder ${repo} already holds a git repo: use "Attach existing repo" instead.`);
  const lines: string[] = [];
  const ver = spec.engineVersion?.trim() || eng.versions[0] || '';
  const test = spec.testCommand?.trim() || eng.testCommand(ver);
  const w = (rel: string, text: string) => { const f = path.join(repo, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };

  mkdirSync(repo, { recursive: true });
  const claude = `# ${spec.name}

Engine: ${eng.label}${ver ? ' ' + ver : ''}. Code root: \`${eng.codeRoot}\`. Tests: \`${eng.testRoot}\`.

## Read first
- docs/GAME.md (handoff: what this game is, links to every doc)
- design/gdd/ (game design documents; edits are reviewed by the CTO Agent)
- docs/architecture/ (decisions)
- production/session-state/active.md (checkpoint: read it first after a restart)

## Rules
- Work only inside this repo (your task worktree). Never touch files outside it.
- Gameplay values are data, not code. Public APIs get doc comments. Every change needs a test or a screenshot.
- Commit messages: Conventional Commits. No secrets in files.
- Test command: \`${test}\`
${spec.mcp.length ? '\n## MCP\n' + spec.mcp.map((m) => `- ${m.name}${m.url ? ' ' + m.url : ''} (see .mcp.json)`).join('\n') + '\n' : ''}`;
  w('CLAUDE.md', claude); w('AGENTS.md', claude);
  if (spec.brief?.trim()) w('design/MASTER_BRIEF.md', spec.brief);
  if (spec.reference?.trim()) w('design/REFERENCE.md', spec.reference);
  w('docs/GAME.md', `# ${spec.name}: handoff\n\n${spec.brief?.trim() || '_Write the one-page brief here._'}\n\n## Documents\n- design/gdd/\n- docs/architecture/\n- production/\n`);
  w('design/gdd/README.md', `# Game design documents\n\nOne file per mechanic. Changing anything here is an L2 decision (CTO approval).\n`);
  if (spec.gddText?.trim()) { w('design/gdd/00-imported.md', `<!-- imported${spec.gddName ? ' from ' + spec.gddName : ''} -->\n\n${spec.gddText.trim()}\n`); lines.push('GDD imported to design/gdd/00-imported.md'); }
  w('docs/architecture/README.md', '# Architecture decisions (ADRs)\n');
  w('production/session-state/active.md', `# Active session state\n\n_Updated by agents; read first after a restart._\n`);
  w('.gitignore', [...eng.gitignore, '.env', '*.key', ''].join('\n'));
  w('codegraph.json', JSON.stringify({ include: eng.codegraphInclude, exclude: ['**/node_modules/**', '**/Library/**', '**/.git/**'] }, null, 2) + '\n');
  if (spec.mcp.length) {
    w('.mcp.json', JSON.stringify({ mcpServers: Object.fromEntries(spec.mcp.map((m) => [m.name, m.url ? { type: 'http', url: m.url } : { command: m.command ?? '', args: m.args ?? [] }])) }, null, 2) + '\n');
    lines.push(`.mcp.json with ${spec.mcp.length} MCP server(s)`);
  }
  w('README.md', `# ${spec.name}\n\nManaged by AI Studio.\n`);
  if (!existsSync(path.join(repo, '.git'))) {
    realGit(repo, ['init', '-q', '-b', 'main']); realGit(repo, ['add', '-A']);
    realGit(repo, ['-c', 'user.name=ai-studio', '-c', 'user.email=ai-studio@localhost.invalid', 'commit', '-q', '-m', 'chore: project scaffold']);
    lines.push('git repo initialised at ' + repo);
  }
  const yaml = {
    version: 1, id: spec.id, name: spec.name, repo: collapseVars(repo, o.vars), mode: 'managed', engine: spec.engine, ...(ver ? { engineVersion: ver } : {}),
    ...(spec.mcp.length ? { mcp: spec.mcp } : {}), profile: spec.profile || 'lean', flow: { codePaths: [eng.codeRoot + '**'], l2Paths: ['**/ProjectSettings/**'] }, build: {}, test: { command: test }, assetTools: [],
  };
  mkdirSync(path.dirname(configFile), { recursive: true });
  writeFileSync(configFile, stringify(yaml), { flag: 'wx' });
  lines.push(`${configFile} written`);
  return { configFile, repo, lines };
}

// ================================================================ attach an existing repo

export interface RepoInspection {
  repo: string;
  exists: boolean;
  isGit: boolean;
  /** Current branch of the repo (becomes baseBranch). */
  branch: string | null;
  clean: boolean | null;
  engine: string;
  engineVersion: string | null;
  /** Sub-folder holding the engine project when it is not the repo root (Unity projects often sit in Unity_Project_X/). */
  engineDir: string | null;
  testCommand: string;
  hasAgentDocs: { claudeMd: boolean; agentsMd: boolean };
  suggestedId: string;
  suggestedName: string;
  /** The declared root the repo sits under, or the one that would be added for it. */
  root: { name: string; dir: string; isNew: boolean } | null;
  /** Reasons the repo cannot be attached as asked. Empty = fine. */
  problems: string[];
  /** Things worth knowing that do not block. */
  notes: string[];
}

const SKIP_DIRS = new Set(['node_modules', 'Library', 'Temp', 'Logs', 'obj', 'Build', 'Builds', '.git']);

/** Engine of a folder, looked for in the folder and its direct sub-folders. Reads a few marker files, writes nothing. */
export function detectEngine(dir: string): { engine: string; version: string | null; sub: string | null } {
  const probe = (d: string): { engine: string; version: string | null } | null => {
    const pv = path.join(d, 'ProjectSettings', 'ProjectVersion.txt');
    if (existsSync(pv)) return { engine: 'unity', version: /m_EditorVersion:\s*(\S+)/.exec(readFileSync(pv, 'utf8'))?.[1] ?? null };
    if (existsSync(path.join(d, 'project.godot'))) return { engine: 'godot', version: /config\/features=PackedStringArray\("(\d+\.\d+)/.exec(readFileSync(path.join(d, 'project.godot'), 'utf8'))?.[1] ?? null };
    const up = safeList(d).find((f) => f.endsWith('.uproject'));
    if (up) { try { return { engine: 'unreal', version: (JSON.parse(readFileSync(path.join(d, up), 'utf8')) as { EngineAssociation?: string }).EngineAssociation ?? null }; } catch { return { engine: 'unreal', version: null }; } }
    return null;
  };
  const top = probe(dir);
  if (top) return { ...top, sub: null };
  for (const name of safeList(dir)) {
    if (name.startsWith('.') || name.startsWith('_') || SKIP_DIRS.has(name)) continue;
    const d = path.join(dir, name);
    try { if (!statSync(d).isDirectory()) continue; } catch { continue; }
    const hit = probe(d);
    if (hit) return { ...hit, sub: name };
  }
  if (existsSync(path.join(dir, 'package.json'))) return { engine: 'web', version: null, sub: null };
  return { engine: 'none', version: null, sub: null };
}
function safeList(d: string): string[] { try { return readdirSync(d); } catch { return []; } }

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 32).replace(/-+$/, '');

/**
 * Everything the wizard shows before attaching a folder: is it a git repo, which branch, which engine (also in a sub-folder), which root it
 * falls under (or which root would be added), and whether the path guard allows it. Reads only.
 */
export function inspectRepo(repoIn: string, access: 'write' | 'read-only', o: ProjectFilesContext): RepoInspection {
  const repo = path.normalize(repoIn.trim().replace(/^"|"$/g, ''));
  const problems: string[] = []; const notes: string[] = [];
  const out: RepoInspection = { repo, exists: false, isGit: false, branch: null, clean: null, engine: 'none', engineVersion: null, engineDir: null, testCommand: 'node --version',
    hasAgentDocs: { claudeMd: false, agentsMd: false }, suggestedId: slugify(path.basename(repo)) || 'project', suggestedName: path.basename(repo), root: null, problems, notes };
  if (!path.isAbsolute(repo)) { problems.push('Give the full path of the folder (for example D:\\Games\\MyGame).'); return out; }
  out.exists = existsSync(repo) && statSync(repo).isDirectory();
  if (!out.exists) { problems.push(`Folder not found: ${repo}`); return out; }
  out.isGit = existsSync(path.join(repo, '.git'));
  if (out.isGit) {
    try { out.branch = realGit(repo, ['symbolic-ref', '--short', 'HEAD']).trim() || null; } catch { notes.push('HEAD is detached; base branch set to "main", change it in the project file if needed.'); }
    try { out.clean = isClean(repo); if (!out.clean) notes.push('The main checkout has uncommitted changes: the merge gate refuses to merge until it is clean.'); } catch { /* no commit yet */ }
    try { realGit(repo, ['rev-parse', '--verify', 'HEAD']); } catch { (access === 'write' ? problems : notes).push('The repo has no commit yet: make a first commit so tasks have a base to branch from.'); }
  } else {
    // Common layout: the git repo is the engine sub-folder (Unity_Project_X/.git), not the folder the user picked. Say so instead of "not git".
    const nested = safeList(repo).filter((n) => !n.startsWith('.') && existsSync(path.join(repo, n, '.git')));
    const hint = nested.length ? ` The git repo is in a sub-folder: ${nested.map((n) => path.join(repo, n)).join(', ')}. Attach that folder instead.` : '';
    if (access === 'write') problems.push(nested.length ? `This folder is not a git repository itself.${hint}` : 'Not a git repository. The studio never initialises a folder it did not create: run "git init" and make a first commit there (with a .gitignore for the engine), then attach again. Or attach it as read-only to only watch it.');
    else notes.push(`Not a git repository: the console can show it, but not its changes.${hint}`);
  }
  const eng = detectEngine(repo);
  out.engine = eng.engine; out.engineVersion = eng.version; out.engineDir = eng.sub;
  const preset = ENGINES.find((e) => e.id === eng.engine)!;
  out.testCommand = preset.testCommand(eng.version ?? '').replace('-projectPath .', `-projectPath ${eng.sub ? `"${eng.sub}"` : '.'}`);
  out.hasAgentDocs = { claudeMd: existsSync(path.join(repo, 'CLAUDE.md')), agentsMd: existsSync(path.join(repo, 'AGENTS.md')) };
  if (!out.hasAgentDocs.claudeMd && !out.hasAgentDocs.agentsMd) notes.push('No CLAUDE.md / AGENTS.md: agents start without project rules. Add one in the repo (the studio does not write into attached repos).');

  // Which root: the deepest declared one that holds the repo; else the repo's parent folder becomes a new root.
  const declared: [string, string][] = [['projects', o.vars.PROJECTS], ...Object.entries(o.vars.roots)];
  const holding = declared.filter(([, d]) => isInside(d, repo) && path.resolve(d).toLowerCase() !== path.resolve(repo).toLowerCase()).sort((a, b) => b[1].length - a[1].length)[0];
  let vars = o.vars;
  if (holding) out.root = { name: holding[0], dir: holding[1], isNew: false };
  else {
    const dir = path.dirname(repo);
    let name = slugify(path.basename(dir)) || 'workspace'; if (name.length < 2) name = 'workspace';
    for (let i = 2; o.vars.roots[name]; i++) name = `${slugify(path.basename(dir)).slice(0, 28) || 'workspace'}-${i}`;
    out.root = { name, dir, isNew: true };
    vars = { ...o.vars, roots: { ...o.vars.roots, [name]: dir } };
  }
  const probe = projectSchema.parse({ version: 1, id: ROOT_NAME.test(out.suggestedId) ? out.suggestedId : 'probe', name: out.suggestedName || 'probe', repo, engine: out.engine, access, mode: 'attached', test: { command: out.testCommand } });
  problems.push(...checkProject(probe, o.studio, vars));
  return out;
}

export interface AttachProjectSpec {
  id: string; name: string; repo: string; profile: string;
  access?: 'write' | 'read-only';
  testCommand?: string;
  mcp?: { name: string; url?: string; command?: string; args?: string[] }[];
}

/**
 * Register an existing repo as a project. Writes ONLY config/projects/<id>.yaml (and, when the repo is under no declared root, adds its parent
 * folder to roots.yaml). Nothing is created, changed or committed inside the repo.
 */
export function attachProject(spec: AttachProjectSpec, o: ProjectFilesContext): NewProjectResult {
  if (!SLUG.test(spec.id)) throw new Error(SLUG_MSG);
  if (!spec.name.trim()) throw new Error('Project name is required.');
  const configFile = localProjectFile(o.vars, spec.id);
  if (existsSync(path.join(o.configDir,'projects',spec.id + '.yaml')) || existsSync(configFile)) throw new Error(`Project "${spec.id}" already exists.`);
  const access = spec.access ?? 'write';
  const insp = inspectRepo(spec.repo, access, o);
  if (insp.problems.length) throw new Error(insp.problems.join(' '));
  const lines: string[] = [];
  let vars = o.vars;
  if (insp.root?.isNew) {
    if (!o.saveRoot) throw new Error(`${insp.repo} is under no declared workspace root.`);
    vars = o.saveRoot(insp.root.name, insp.root.dir);
    lines.push(`workspace root "${insp.root.name}" = ${insp.root.dir} added (data/roots.yaml, this machine only)`);
  }
  const yaml = {
    version: 1, id: spec.id, name: spec.name.trim(), repo: collapseVars(insp.repo, vars), mode: 'attached', access, baseBranch: insp.branch ?? 'main',
    engine: insp.engine, ...(insp.engineVersion ? { engineVersion: insp.engineVersion } : {}),
    ...(spec.mcp?.length ? { mcp: spec.mcp } : {}), profile: spec.profile || 'lean', flow: { codePaths: [(insp.engineDir ? insp.engineDir + '/' : '') + (ENGINES.find((e) => e.id === insp.engine)?.codeRoot ?? '') + '**'], l2Paths: ['**/ProjectSettings/**'] }, build: {}, test: { command: spec.testCommand?.trim() || insp.testCommand }, assetTools: [],
  };
  projectSchema.parse(expandVars(yaml, vars));
  mkdirSync(path.dirname(configFile), { recursive: true });
  writeFileSync(configFile, stringify(yaml), { flag: 'wx' });
  lines.push(`attached ${insp.repo} (${insp.engine}${insp.engineVersion ? ' ' + insp.engineVersion : ''}${insp.engineDir ? ' in ' + insp.engineDir + '/' : ''}, base branch ${yaml.baseBranch}, ${access})`);
  lines.push(`${configFile} written; nothing was written into the repo`);
  lines.push(...insp.notes);
  return { configFile, repo: insp.repo, lines };
}
