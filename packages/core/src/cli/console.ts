import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loginState, type LoginState } from '../accountsStatus.js';
import { pathVarsFor } from '../paths.js';
import { studioDataFor } from '../ops/studioData.js';
import { projectGuard } from '../pathGuard.js';
import { loadConfig } from '../loader.js';
import { PaperclipClient } from '../paperclip/client.js';
import { seedCompany } from '../seed/apply.js';
import { modelCatalogReader } from '../console/modelCatalog.js';
import { startConsole } from '../console/server.js';

// Usage: tsx src/cli/console.ts [--port 3200] [--no-auth (dev/screenshots only)] [--open] [--base http://127.0.0.1:3100/api]
// The studio console: live company graph (2D / 2.5D / 3D), Client decisions and CTO messages, accounts and API keys,
// routines. Binds to 127.0.0.1 only. Stop it with Ctrl+C.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const configDir = path.join(aiStudio, 'config');
const homeDir = os.homedir();
const api = new PaperclipClient(val('base'));
// One-time move of the old sibling folders (Personal\reports, \audit, \backups, \.secrets) into ${DATA}.
const studioData = studioDataFor(configDir);
for (const l of studioData.migrated) console.log('data: ' + l);

const handle = await startConsole({
  api, configDir, homeDir, ...(flag('no-auth') ? {} : { dataDir: studioData.vars.DATA }), paperclipOrigin: (val('base') ?? 'http://127.0.0.1:3100/api').replace(/\/api\/?$/, ''),
  modelCatalogs: modelCatalogReader(studioData.vars.DATA),
  loginStates: async (secretNames) => {
    const { accounts } = loadConfig(configDir, (d) => readdirSync(d), homeDir);
    const out: Record<string, LoginState> = {};
    for (const [id, a] of Object.entries(accounts.accounts)) out[id] = loginState(a, secretNames);
    return out;
  },
  applyToAgents: async (projectId) => {
    const { studio, accounts, projects } = loadConfig(configDir, (d) => readdirSync(d), homeDir);
    const project = projects.find((p) => p.id === projectId)!;
    const guard = projectGuard(studio, pathVarsFor(configDir));
    const rep = await seedCompany(api, studio, accounts, project, guard, {});
    if (rep.plan.problems.length) throw new Error(rep.plan.problems.join('; '));
    return `Applied to ${project.id}: ${rep.updated.length} agent(s) updated, ${rep.created.length} created, ${rep.skippedExisting.length} unchanged.`;
  },
}, { port: Number(val('port') ?? 3200) });

const home = `${handle.origin}/studio/`;
console.log(`AI Studio (one web, one port): ${home}   (Paperclip's own UI is the tab "Paperclip" inside it; Ctrl+C to stop)`);
if (flag('open')) spawn('cmd', ['/c', 'start', '', home], { stdio: 'ignore', detached: true }).unref();
process.on('SIGINT', () => { void handle.close().then(() => process.exit(0)); });
