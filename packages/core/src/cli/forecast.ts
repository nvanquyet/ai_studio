import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { PaperclipClient, asList } from '../paperclip/client.js';
import { buildVelocity, forecast, progressOf, SIZES, type DoneTask, type PlanTask, type Size } from '../forecast/forecast.js';
import { renderGanttHtml, type GanttRow } from '../forecast/render.js';
import { forecastFromIssues, type AgentDept, type IssueRow } from '../forecast/fromIssues.js';
import { studioDataFor } from '../ops/studioData.js';

// Usage: tsx src/cli/forecast.ts [--company "AI Game Studio"] [--demo]
// Reads issues from Paperclip: size comes from a label "size-s|m|l" (default M), the department from the assigned agent, dependencies from blockedBy.
// Writes ai-studio/data/reports/forecast.html (timeline) and prints a summary. --demo uses a built-in sample plan, handy to see the page.
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const { dirs } = studioDataFor(path.join(aiStudio, 'config'));
const { studio } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));
const capacity = Object.fromEntries(studio.departments.map((d) => [d.id, d.maxConcurrent]));
const now = new Date();

let done: DoneTask[] = []; let plan: (PlanTask & { done: boolean })[] = []; let rows: GanttRow[] = [];

if (flag('demo')) {
  plan = [
    { id: 'DEMO-1', department: 'design', size: 'M', dependsOn: [], done: true },
    { id: 'DEMO-2', department: 'engineering', size: 'L', dependsOn: ['DEMO-1'], done: false, progress: 0.25 },
    { id: 'DEMO-3', department: 'art-2d', size: 'L', dependsOn: ['DEMO-1'], done: false },
    { id: 'DEMO-4', department: 'qa', size: 'M', dependsOn: ['DEMO-2', 'DEMO-3'], done: false },
    { id: 'DEMO-5', department: 'security', size: 'S', dependsOn: ['DEMO-2'], done: false },
    { id: 'DEMO-6', department: 'devops', size: 'S', dependsOn: ['DEMO-4', 'DEMO-5'], done: false },
  ];
  rows = plan.map((t) => ({ id: t.id, title: `Sample task ${t.id}`, department: t.department, status: t.done ? 'done' : 'todo' }));
} else {
  const api = new PaperclipClient(val('base'));
  const company = asList<{ id: string; name: string }>(await api.request('GET', '/companies'), 'companies').find((c) => c.name === (val('company') ?? studio.company.name));
  if (!company) { console.error('company not found'); process.exit(2); }
  const view = forecastFromIssues(studio,
    asList<IssueRow>(await api.request('GET', `/companies/${company.id}/issues?limit=500`), 'issues'),
    asList<AgentDept>(await api.request('GET', `/companies/${company.id}/agents`), 'agents'));
  mkdirSync(dirs.reports, { recursive: true });
  const out = path.join(dirs.reports, 'forecast.html');
  writeFileSync(out, renderGanttHtml(view.forecast, view.rows, now, `Forecast: ${studio.company.name}`));
  console.log(`open ${view.open}, done ${view.done}, progress ${view.burn.percent}%, ETA +${view.forecast.totalHours.toFixed(1)}h, history-based estimates ${view.historyEstimates}`);
  console.log(`critical path: ${view.forecast.criticalPath.join(' -> ') || '(none)'}`);
  console.log(`wrote ${out}`);
  process.exit(0);
}

const velocity = buildVelocity(done, studio.departments.map((d) => d.id));
const known = new Set(plan.map((t) => t.id));
const open = plan.filter((t) => !t.done).map(({ done: _d, ...t }) => ({ ...t, dependsOn: t.dependsOn.filter((d) => known.has(d) && !plan.find((p) => p.id === d)!.done) }));
const f = forecast(open, velocity, capacity);
const burn = progressOf(plan, velocity);

mkdirSync(dirs.reports, { recursive: true });
const out = path.join(dirs.reports, flag('demo') ? 'forecast-demo.html' : 'forecast.html');
writeFileSync(out, renderGanttHtml(f, rows, now, flag('demo') ? 'Forecast (sample plan)' : `Forecast: ${studio.company.name}`));
const usedHistory = Object.values(velocity).flatMap((v) => SIZES.map((s) => v[s])).filter((v) => v.source === 'history').length;
console.log(`open ${open.length}, done ${plan.length - open.length}, progress ${burn.percent}%, ETA +${f.totalHours.toFixed(1)}h, history-based estimates ${usedHistory}`);
console.log(`critical path: ${f.criticalPath.join(' -> ') || '(none)'}`);
console.log(`wrote ${out}`);
