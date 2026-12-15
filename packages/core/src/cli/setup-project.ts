import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { PaperclipClient } from '../paperclip/client.js';
import { pathVarsFor } from '../paths.js';
import { setupProject } from '../seed/projectSetup.js';

// Usage: tsx src/cli/setup-project.ts --project demo [--base http://127.0.0.1:3100/api]
// Creates (or updates) the git repo and the Paperclip project for a studio project: one isolated git worktree per issue,
// with the worktrees kept OUTSIDE the repo so the main checkout stays clean. The console's Projects tab does the same.
// An attached project (an existing repo anywhere under a workspace root) is never initialised: it must already be a git repo.
const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const { studio, projects } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const project = projects.find((p) => p.id === val('project'));
if (!project) { console.error(`unknown --project. Known: ${projects.map((p) => p.id).join(', ')}`); process.exit(2); }
try { for (const l of await setupProject(new PaperclipClient(val('base')), studio, project, pathVarsFor(path.join(aiStudio, 'config')))) console.log(l); }
catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(2); }
