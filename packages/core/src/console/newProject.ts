import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { realGit } from '../gate/git.js';
import { assertWorkingDir } from '../pathGuard.js';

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
  id: string; name: string; engine: string; engineVersion?: string; profile: string; brief?: string;
  /** pasted game design text, or the content of a file the owner picked; saved as design/gdd/00-imported.md */
  gddText?: string; gddName?: string;
  mcp: { name: string; url?: string; command?: string; args?: string[] }[];
  testCommand?: string;
}
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}$/;

export interface NewProjectResult { configFile: string; repo: string; lines: string[] }

/** Writes config/projects/<id>.yaml and the repo scaffold. Refuses an existing id. Pure disk work; Paperclip registration happens afterwards. */
export function createProjectFiles(spec: NewProjectSpec, o: { configDir: string; projectsRoot: string; deniedPaths?: readonly string[]; collapse?: (p: string) => string }): NewProjectResult {
  if (!SLUG.test(spec.id)) throw new Error('Project id: 2-39 characters, lowercase letters, digits and dashes.');
  if (!spec.name.trim()) throw new Error('Project name is required.');
  const eng = ENGINES.find((e) => e.id === spec.engine);
  if (!eng) throw new Error(`Unknown engine "${spec.engine}".`);
  const configFile = path.join(o.configDir, 'projects', `${spec.id}.yaml`);
  if (existsSync(configFile)) throw new Error(`Project "${spec.id}" already exists.`);
  const repo = path.join(o.projectsRoot, spec.id);
  assertWorkingDir(repo, { allowedRoots: [o.projectsRoot], deniedPaths: o.deniedPaths ?? [] });
  if (existsSync(repo) && existsSync(path.join(repo, '.git'))) throw new Error(`Folder ${repo} already holds a git repo.`);
  const lines: string[] = [];
  const ver = spec.engineVersion?.trim() || eng.versions[0] || '';
  const test = spec.testCommand?.trim() || eng.testCommand(ver);
  const w = (rel: string, text: string) => { const f = path.join(repo, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };

  mkdirSync(repo, { recursive: true });
  const claude = `# ${spec.name}

Engine: ${eng.label}${ver ? ' ' + ver : ''}. Code root: \`${eng.codeRoot}\`. Tests: \`${eng.testRoot}\`.

## Read first
- docs/GAME.md (handoff: what this game is, links to every doc)
- design/gdd/ (game design documents; do not edit without a CTO approval)
- docs/architecture/ (decisions)
- production/session-state/active.md (checkpoint: read it first after a restart)

## Rules
- Work only inside this repo (your task worktree). Never touch files outside it.
- Gameplay values are data, not code. Public APIs get doc comments. Every change needs a test or a screenshot.
- Commit messages: Conventional Commits. No secrets in files.
- Test command: \`${test}\`
${spec.mcp.length ? '\n## MCP\n' + spec.mcp.map((m) => `- ${m.name}${m.url ? ' ' + m.url : ''} (see .mcp.json)`).join('\n') + '\n' : ''}`;
  w('CLAUDE.md', claude); w('AGENTS.md', claude);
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
    version: 1, id: spec.id, name: spec.name, repo: o.collapse ? o.collapse(repo) : repo, engine: spec.engine, ...(ver ? { engineVersion: ver } : {}),
    ...(spec.mcp.length ? { mcp: spec.mcp } : {}), profile: spec.profile || 'lean', build: {}, test: { command: test }, assetTools: [],
  };
  writeFileSync(configFile, stringify(yaml));
  lines.push(`config/projects/${spec.id}.yaml written`);
  return { configFile, repo, lines };
}
