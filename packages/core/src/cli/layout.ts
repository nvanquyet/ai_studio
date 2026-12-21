import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loginState } from '../accountsStatus.js';
import { loadConfig } from '../loader.js';
import { pathVarsFor, saveRoot } from '../paths.js';
import { preflight, preflightMarkdown } from '../agency/preflight.js';
import { prepareInstance } from '../agency/instance.js';
import { readBrief, stateOf } from '../agency/state.js';
import { writeStepReport } from '../ops/changeReport.js';
import { machineIo } from '../studioLayout/machine.js';
import { MCP_PRESETS, mcpStatus, startMcp } from '../studioLayout/mcp.js';
import { initLayout, UNITY_PACKAGES } from '../studioLayout/scaffold.js';
import { installedEditors, setupUnity } from '../studioLayout/unity.js';

/*
 * The studio layout tool: one game = one ROOT folder.
 *
 *   pnpm layout init --root D:\Games\MyGame --name "My Game" --unity-version 6000.0.40f1 [--id my-game] [--base develop]
 *                    [--packages "com.unity.inputsystem;..."] [--mcp unity-mcp,blender-mcp] [--brief-file brief.md] [--gdd-file gdd.md]
 *        creates ROOT/{Project (git repo: .claude, skills, docs, design, tools), Modeling, UI-UX, Screenshots, Reports, .studio}
 *        and registers the game (the config lives in ROOT/.studio, ai-studio stays clean). Adds only what is missing.
 *   pnpm layout unity <id>      step 2: the real Unity Editor creates UNITY_PROJECT_<NAME>, installs packages and the studio tools, commits
 *   pnpm layout mcp <id> [--start]   MCP server status; --start launches the ones that can be started
 *   pnpm layout check <id>      the preflight Start runs (paths, git, Unity, input, logins, MCP, Paperclip) -> ROOT/Reports/checks
 *   pnpm layout editors         installed Unity editors
 */
const args = process.argv.slice(2);
const cmd = args[0];
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const list = (v: string | undefined) => (v ?? '').split(/[;,]/).map((x) => x.trim()).filter(Boolean);
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const configDir = path.join(aiStudio, 'config');
const load = () => loadConfig(configDir, (d) => readdirSync(d));
const vars = () => pathVarsFor(configDir);
const fail = (m: string): never => { console.error(m); process.exit(2); };
const project = (id: string | undefined) => {
  const cfg = load();
  const p = cfg.projects.find((x) => x.id === id);
  if (!p) fail(`unknown project "${id ?? ''}". Known: ${cfg.projects.map((x) => x.id).join(', ') || '(none)'}`);
  if (!p!.layout) fail(`${p!.id} is not a studio-layout project (no layout: in its config)`);
  return { cfg, p: p! };
};

try {
  if (cmd === 'init') {
    const root = val('root'); const name = val('name'); const unityVersion = val('unity-version');
    if (!root || !name || !unityVersion) fail('usage: pnpm layout init --root <absolute dir> --name "<Game Name>" --unity-version <e.g. 6000.0.40f1> [--id] [--base] [--packages] [--mcp] [--brief-file] [--gdd-file]');
    const file = (f?: string) => (f ? readFileSync(path.resolve(f), 'utf8') : undefined);
    const v = vars();
    const r = initLayout({
      root: path.resolve(root!), name: name!, id: val('id'), unityVersion: unityVersion!, baseBranch: val('base'),
      packages: val('packages') ? list(val('packages')) : undefined, mcp: val('mcp') ? list(val('mcp')) : undefined,
      brief: file(val('brief-file')), gdd: file(val('gdd-file')), profile: val('profile'),
    }, { configDir, studio: load().studio, vars: v, saveRoot: (n, d) => pathVarsFor(configDir, process.env, saveRoot(v.DATA, n, d)) });
    for (const l of r.lines) console.log(l);
    console.log(`\nNext: pnpm layout unity ${r.id}   (then fill design/, pnpm layout check ${r.id}, Start in the console)`);
  } else if (cmd === 'unity') {
    const { p } = project(args[1]);
    const r = await setupUnity(p, { configDir, dataDir: vars().DATA, onLine: (l) => console.log(l) });
    console.log(r.ok ? '\nUnity project ready. Report: ' + r.report : '\nUnity setup FAILED. Report: ' + r.report);
    if (!r.ok) process.exit(1);
  } else if (cmd === 'mcp') {
    const { p } = project(args[1]);
    if (args.includes('--start')) for (const l of startMcp(p.mcp, p.repo)) console.log(l);
    for (const m of await mcpStatus(p.mcp)) console.log(`${m.ok ? 'OK  ' : 'DOWN'} ${m.name} (${m.kind}) ${m.detail}`);
    if (!p.mcp.length) console.log('no MCP servers configured. Presets: ' + MCP_PRESETS.map((m) => m.id).join(', '));
  } else if (cmd === 'check') {
    const { cfg, p } = project(args[1]);
    const v = vars();
    const dir = prepareInstance(v, cfg, p, 'http://127.0.0.1:3100/api');
    const logins = Object.fromEntries(Object.entries(cfg.accounts.accounts).map(([id, a]) => [id, loginState(a)]));
    const io = machineIo(p, { logins, paperclip: async () => { try { return (await fetch('http://127.0.0.1:3100/api/health')).ok; } catch { return false; } } });
    const r = await preflight(p, cfg, v, readBrief(dir, p), io, Math.max(1, stateOf(dir).phase));
    const md = preflightMarkdown(r);
    console.log(md);
    console.log('\nReport: ' + writeStepReport(v.DATA, p.id, 'checks', 'Preflight ' + (r.ok ? 'READY' : 'BLOCKED') + ' (CLI)', md));
    if (!r.ok) process.exit(1);
  } else if (cmd === 'editors') {
    const eds = installedEditors();
    for (const e of eds) console.log(e.version.padEnd(16) + e.path);
    if (!eds.length) console.log('no Unity editor found (install one with Unity Hub, or set UNITY_EDITOR)');
  } else if (cmd === 'packages') {
    for (const pk of UNITY_PACKAGES) console.log(`${pk.on ? '[x]' : '[ ]'} ${pk.id}  ${pk.label}${pk.note ? ' (' + pk.note + ')' : ''}`);
  } else {
    console.log('pnpm layout init | unity <id> | mcp <id> [--start] | check <id> | editors | packages   (see src/cli/layout.ts)');
    if (cmd) process.exit(2);
  }
} catch (e) { fail(e instanceof Error ? e.message : String(e)); }
