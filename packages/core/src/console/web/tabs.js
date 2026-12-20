// Tabs: Dashboard (per project), Tasks, Forecast, Org, Security, Skills, Costs, Projects, Ops, Report. Each renderX(el, ...) fills one <section>.
import { h, clear, get, post, toast } from './dom.js';
import { glbViewer, diffView } from './viewers.js';

const tag = (t, cls = '') => h('span', { class: 'tag ' + cls }, t);
const LEVEL = { L0: 'ok', L1: '', L2: 'warn' };
const STATUS_TAG = { done: 'ok', in_progress: '', in_review: 'warn', blocked: 'bad', todo: 'mut' };
const when = (iso) => { if (!iso) return ''; const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 90 ? `${Math.round(s)}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
const fail = (el, e) => clear(el).append(h('p', { class: 'muted' }, 'Could not load: ' + e.message));
const act = async (fn, okText) => { try { const r = await fn(); if (okText) toast(okText); return r; } catch (e) { toast(e.message, true); return null; } };
const q = (project) => (project ? `project=${encodeURIComponent(project)}` : '');
const stat = (a, b, c) => h('div', { class: 'stat' }, h('div', { class: 'muted small' }, a), h('div', { class: 'big' }, b), h('div', { class: 'muted small' }, c));
const cleanTitle = (t) => t.replace(/\s\[\d{10}\]$/, '');

// ================================================================ Tasks
let openTask = null;
let taskProject = null;
export async function renderTasks(el, project) {
  if (taskProject !== project) { openTask = null; taskProject = project; }
  let data;
  try { data = await get('/studio-api/tasks?' + q(project)); } catch (e) { return fail(el, e); }
  if (taskProject !== project) return;
  clear(el);
  const refresh = () => renderTasks(el, project);
  const cols = [['todo', 'To do'], ['in_progress', 'In progress'], ['in_review', 'In review'], ['blocked', 'Blocked'], ['done', 'Done']];
  const board = h('div', { class: 'board' });
  for (const [st, label] of cols) {
    const items = data.tasks.filter((t) => t.status === st);
    board.append(h('div', { class: 'col' }, h('h3', {}, label, ' ', h('span', { class: 'pill alt' }, items.length)), items.map((t) => h('div', { class: 'tcard' + (openTask === t.identifier ? ' sel' : ''), onclick: () => { openTask = t.identifier; refresh(); } },
      h('div', { class: 't' }, h('b', {}, t.identifier), ' ', cleanTitle(t.title)), h('div', { class: 'small muted' }, [t.department, t.agent].filter(Boolean).join(' / ')),
      h('div', {}, tag(t.level, LEVEL[t.level]), t.reviewer ? tag('review: ' + t.reviewer, 'mut') : null, ...t.labels.map((l) => tag(l, 'mut')))))));
  }
  el.append(board);
  if (openTask) { const box = h('div', { class: 'detailbox' }); el.append(box); await renderTaskDetail(box, project, openTask, refresh); }
}

export async function renderTaskDetail(box, project, ref, refresh, previous = '') {
  if (!box.isConnected) return;
  let d; try { d = await get(`/studio-api/tasks/${encodeURIComponent(ref)}?${q(project)}`); } catch (e) { return fail(box, e); }
  if (!box.isConnected) return;
  const signature = JSON.stringify(d);
  const t = d.task;
  if (!d.merged && !new URLSearchParams(location.search).has('static')) setTimeout(() => {
    if (box.isConnected && box.closest('.tab.on')) renderTaskDetail(box,project,ref,refresh,signature);
  }, 6000);
  if (previous === signature) {
    for (const image of box.querySelectorAll('.renders img')) {
      const url = new URL(image.src); url.searchParams.set('t',Date.now()); image.src = url.href;
    }
    return;
  }
  clear(box);
  box.append(h('div', { class: 'dh1' }, h('b', {}, t.identifier), ' ', cleanTitle(t.title), ' ', tag(t.status, STATUS_TAG[t.status]), tag(t.level, LEVEL[t.level]), d.merged ? tag('merged', 'ok') : null, h('button', { style: 'margin-left:auto', onclick: () => { openTask = null; refresh(); } }, 'Close')));
  box.append(h('div', { class: 'steps' }, d.steps.map((s) => h('div', { class: 'step ' + s.state }, h('b', {}, s.label), s.note ? h('div', { class: 'small' }, s.note) : null))));
  if (d.description) box.append(h('details', {}, h('summary', {}, 'Assignment'), h('pre', { class: 'desc' }, d.description)));

  if (d.commits?.length) box.append(h('pre',{ class: 'desc' },d.commits.join('\n')));
  if (d.evidence) {
    const e = d.evidence;
    if (e.direction) box.append(h('p', { class:'notice' }, h('b', {}, e.direction.sent ? 'CTO update sent · ' : 'CTO update queued · '), e.direction.text));
    box.append(h('div', { class: 'small muted' }, 'Commit ', h('code', {}, e.head ?? 'pending'), ' · Merge ', h('code', {}, e.merged ?? 'pending')));
    for (const [key, title] of [['test','Test results'],['review','Independent review'],['cto','CTO Agent decision']]) {
      if (e.checks?.[key]) box.append(h('details', {}, h('summary', {}, title), h('pre', { class: 'desc' }, e.checks[key])));
    }
  }
  if (d.files.length) {
    box.append(h('h3', {}, 'Output files'));
    const prev = h('div', { class: 'preview' });
    const url = (p) => `/studio-api/task-file?issue=${encodeURIComponent(ref)}&project=${encodeURIComponent(project)}&path=${encodeURIComponent(p)}`;
    const mark = { image: '[img] ', model: '[3D] ', video: '[vid] ' };
    const images = d.files.filter((f) => f.kind === 'image');
    if (images.length) box.append(h('div', { class: 'renders' }, images.slice(0,8).map((f) => h('img', { src: url(f.path), alt: f.path, title: f.path, loading: 'lazy' }))));
    box.append(h('div', { class: 'files' }, d.files.map((f) => h('button', { class: 'file', onclick: async () => {
      clear(prev).append(h('div', { class: 'muted small' }, f.path));
      if (f.kind === 'image') prev.append(h('img', { src: url(f.path), alt: f.path }));
      else if (f.kind === 'video') prev.append(h('video', { src: url(f.path), controls: true }));
      else if (f.kind === 'model') prev.append(await glbViewer(url(f.path)));
      else if (f.kind === 'text') { try { const r = await fetch(url(f.path)); prev.append(h('pre', { class: 'desc' }, await r.text())); } catch (e) { prev.append(h('p', {}, e.message)); } }
      else prev.append(h('p', { class: 'muted' }, 'No preview for this file type.'));
    } }, (mark[f.kind] ?? '') + f.path, f.bytes != null ? h('span', { class: 'muted small' }, ` ${f.bytes} B`) : null))), prev);
  }
  if (d.diff) box.append(h('details', {}, h('summary', {}, `Changes (diff)${d.diffTruncated ? ' - truncated' : ''}`), diffView(d.diff)));
  if (d.workspace) box.append(h('div', { class: 'small muted' }, `branch ${d.workspace.branch} (from ${d.workspace.base})${d.workspace.exists ? '' : ' - worktree already removed'}`));
  box.append(h('h3', {}, 'Comments and hand-offs'), d.comments.length ? h('div', {}, d.comments.map((c) => h('div', { class: 'comment' }, h('div', { class: 'small muted' }, `${c.who} - ${when(c.at)}`), h('pre', { class: 'desc' }, c.body)))) : h('p', { class: 'muted' }, 'No comments yet.'));
}

// ================================================================ Forecast
export async function renderForecast(el, project) {
  let f; try { f = await get('/studio-api/forecast?' + q(project)); } catch (e) { return fail(el, e); }
  clear(el);
  if (!f) return el.append(h('p', { class: 'muted' }, 'No project.'));
  el.append(h('h2', {}, 'Forecast', h('small', {}, 'velocity = median hours of finished tasks per department and size; defaults until there is history')),
    h('div', { class: 'cards3' }, stat('Estimated finish', f.open ? new Date(f.etaAt).toLocaleString() : 'nothing open', f.open ? `in ${f.totalHours.toFixed(1)} h` : ''), stat('Issued batch progress', `${f.burn.percent}%`, `${f.done} done, ${f.open} open`), stat('Critical path', f.criticalPath.join(' > ') || '-', `${f.historyEstimates} estimate(s) from real history`)));
  if (f.warnings.length) el.append(h('div', { class: 'note' }, f.warnings.join('; ')));
  if (f.tasks.length) {
    const total = Math.max(f.totalHours, 0.1); const depts = [...new Set(f.tasks.map((x) => x.department))];
    const g = h('div', { class: 'gantt' });
    for (const dpt of depts) g.append(h('div', { class: 'grow' }, h('div', { class: 'glabel' }, dpt), h('div', { class: 'gtrack' }, f.tasks.filter((x) => x.department === dpt).map((x) => h('div', { class: 'gbar' + (x.critical ? ' crit' : ''), style: `left:${(x.startHour / total) * 100}%;width:${Math.max(((x.endHour - x.startHour) / total) * 100, 2)}%`, title: `${x.id} ${x.title}\n${new Date(x.startAt).toLocaleString()} -> ${new Date(x.endAt).toLocaleString()}` }, x.id)))));
    el.append(g, h('div', { class: 'small muted' }, `0 h ... ${f.totalHours.toFixed(1)} h from now. Red bars are on the critical path.`));
  } else el.append(h('p', { class: 'muted' }, 'No open work to schedule.'));
  if (f.velocity.length) el.append(h('h3', {}, 'Measured velocity (hours)'), h('table', {}, h('thead', {}, h('tr', {}, ['Department', 'S', 'M', 'L'].map((x) => h('th', {}, x)))), h('tbody', {}, f.velocity.map((v) => h('tr', {}, h('td', {}, v.department), ['S', 'M', 'L'].map((s) => h('td', {}, `${v[s].hours.toFixed(1)} (${v[s].source === 'history' ? v[s].samples + ' samples' : 'default'})`)))))));
}

// ================================================================ Org
export async function renderOrg(el, project) {
  let o; try { o = await get('/studio-api/org?' + q(project)); } catch (e) { return fail(el, e); }
  clear(el).append(h('h2', {}, 'Organisation', h('small', {}, 'Project roles, models and accounts')), h('div', { class: 'orgtop' }, h('div', { class: 'orgnode cto' }, 'CTO Agent')));
  const grid = h('div', { class: 'orggrid' });
  const dot = (s) => ({ running: 'running', idle: 'idle', error: 'error' }[s] || 'off');
  for (const d of o.departments) {
    grid.append(h('div', { class: 'dept' + (d.enabled ? '' : ' off') },
      h('div', { class: 't' }, d.name, ' ', d.enabled ? null : tag('off in profile', 'mut')),
      h('div', { class: 'small muted' }, `${d.adapter}${d.model ? ' / ' + d.model : ''}`),
      h('div', { class: 'small' }, 'account ', h('code', {}, d.account ?? '?')),
      h('div', { class: 'small muted' }, `budget $${d.budgetMonthlyUsd}/mo - ${d.maxConcurrent} at once - ${d.skills} skills`),
      d.reviewers.length ? h('div', { class: 'small muted' }, 'reviewed by: ' + d.reviewers.join(', ')) : null,
      d.roles.map((r) => h('div', { class: 'role' }, h('i', { class: 'dot ' + dot(r.status) }), ` ${r.title}`, h('span', { class: 'muted small' }, `  ${r.status}`),
        r.agentId ? h('span', { class: 'rbtn' }, h('button', { title: 'Pause', onclick: () => act(() => post(`/studio-api/agents/${r.agentId}/pause`, {}), 'Paused') }, '||'), h('button', { title: 'Resume', onclick: () => act(() => post(`/studio-api/agents/${r.agentId}/resume`, {}), 'Resumed') }, '>'), h('button', { title: 'Wake up now', onclick: () => act(() => post(`/studio-api/agents/${r.agentId}/wakeup`, {}), 'Woken') }, '!')) : null))));
  }
  el.append(grid);
}

// ================================================================ Security
export async function renderSecurity(el, projects) {
  let s; try { s = await get('/studio-api/security'); } catch (e) { return fail(el, e); }
  clear(el).append(h('h2', {}, 'Security', h('small', {}, 'skills vetting, audit chain, backups, secrets')));
  el.append(h('div', { class: 'cards3' },
    h('div', { class: 'stat' }, h('div', { class: 'muted small' }, 'Skill supply chain'), h('div', { class: 'big' }, `${s.skills.total} skills`), h('div', { class: 'small' }, Object.entries(s.skills.byScan).map(([k, v]) => tag(`${k}: ${v}`, k === 'block' ? 'bad' : k === 'review' ? 'warn' : 'ok')))),
    h('div', { class: 'stat' }, h('div', { class: 'muted small' }, 'Audit log (hash chain)'), h('div', { class: 'big' }, s.audit.ok ? 'chain OK' : 'BROKEN'), h('div', { class: 'small muted' }, `${s.audit.entries} entries${s.audit.lastAt ? ', last ' + when(s.audit.lastAt) : ''}${s.audit.reason ? ' - ' + s.audit.reason : ''}`), h('button', { onclick: async () => { const r = await act(() => post('/studio-api/ops/audit-export', {})); if (r) { toast(`Audit: +${r.added} entries (total ${r.total})`); renderSecurity(el, projects); } } }, 'Export now')),
    h('div', { class: 'stat' }, h('div', { class: 'muted small' }, 'Encrypted backup'), h('div', { class: 'big' }, s.backups.latest ? when(s.backups.latest.createdAt) : 'none yet'), h('div', { class: 'small muted' }, s.backups.latest ? s.backups.latest.files.join(', ') : 'create one in the Ops tab'))));
  el.append(h('h3', {}, 'Keys and database'), h('div', {}, s.keys.map((k) => tag(`${k.name}: ${k.present ? 'present' : 'MISSING'}`, k.present ? 'ok' : 'bad')), s.paperclipDb ? tag(`Paperclip DB backup: ${s.paperclipDb.status}${s.paperclipDb.latestBackup?.ageHours != null ? ' (' + s.paperclipDb.latestBackup.ageHours.toFixed(1) + ' h old)' : ''}`, s.paperclipDb.status === 'ok' ? 'ok' : 'warn') : null));
  if (s.skills.review.length) el.append(h('h3', {}, 'Skills flagged for review'), h('table', {}, h('thead', {}, h('tr', {}, ['Department', 'Skill', 'Source', 'Findings'].map((x) => h('th', {}, x)))), h('tbody', {}, s.skills.review.map((k) => h('tr', {}, h('td', {}, k.department), h('td', {}, k.skill), h('td', {}, k.source), h('td', {}, k.findings))))));
  el.append(h('h3', {}, 'Secret scan of a project\'s main branch'));
  const out = h('div', {});
  el.append(h('div', { class: 'gatebar' }, projects.map((p) => h('button', { onclick: async () => {
    const r = await act(() => post('/studio-api/security/scan', { project: p.id })); if (!r) return;
    clear(out).append(h('div', {}, tag(`${p.id}: ${r.scanned} files scanned`), tag(`${r.findings.length} finding(s)`, r.findings.length ? 'bad' : 'ok')), ...r.findings.map((f) => h('div', { class: 'small' }, `${f.rule}  ${f.file}:${f.line}  ${f.redacted}`)));
  } }, `Scan ${p.id}`))), out);
}

// ================================================================ Skills
export async function renderSkills(el) {
  let s; try { s = await get('/studio-api/skills'); } catch (e) { return fail(el, e); }
  clear(el).append(h('h2', {}, 'Skills per department', h('small', {}, 'community and own skills, pinned by commit and scanned before use')));
  for (const d of s.departments) el.append(h('details', {}, h('summary', {}, `${d.name} `, h('span', { class: 'pill alt' }, d.skills.length)), h('table', {}, h('thead', {}, h('tr', {}, ['Skill', 'Source', 'Commit', 'License', 'Scan'].map((x) => h('th', {}, x)))), h('tbody', {}, d.skills.map((k) => h('tr', {}, h('td', {}, k.name), h('td', {}, k.source), h('td', {}, k.commit ?? '-'), h('td', {}, k.license), h('td', {}, tag(k.scan + (k.findings ? ` (${k.findings})` : ''), k.scan === 'review' ? 'warn' : k.scan === 'block' || k.scan === 'missing' ? 'bad' : 'ok'))))))));
}

// ================================================================ Costs
export async function renderCosts(el) {
  let c; try { c = await get('/studio-api/costs'); } catch (e) { return fail(el, e); }
  clear(el).append(h('h2', {}, 'Costs and budgets'), h('div', { class: 'cards3' }, stat('Spend this month', `$${(c.spendCents / 100).toFixed(2)}`, `${c.events} billable events`), stat('Company budget', c.budgetCents ? `$${(c.budgetCents / 100).toFixed(2)}` : 'not set', '')), h('p', { class: 'muted small' }, c.note));
  el.append(h('table', {}, h('thead', {}, h('tr', {}, ['Department', 'Budget / month', 'Spent', 'API runs', 'Subscription runs', 'Tokens', ''].map((x) => h('th', {}, x)))), h('tbody', {}, c.departments.map((d) => h('tr', {}, h('td', {}, d.name), h('td', {}, '$' + d.budgetUsd), h('td', {}, '$' + d.spendUsd.toFixed(2)), h('td', {}, d.apiRuns), h('td', {}, d.subscriptionRuns), h('td', {}, d.tokens.toLocaleString()), h('td', {}, d.budgetUsd ? h('div', { class: 'bar' }, h('div', { class: 'barfill' + (d.percent > 80 ? ' hot' : ''), style: `width:${Math.min(d.percent, 100)}%` })) : null))))));
}

// ================================================================ Projects
export async function renderProjects(el) {
  let ps; try { ps = await get('/studio-api/projects'); } catch (e) { return fail(el, e); }
  clear(el).append(h('h2', {}, 'Projects', h('small', {}, 'set a project up, create its agents and routines')));
  const run = (id, what, body = {}) => act(async () => { const r = await post(`/studio-api/projects/${id}/${what}`, body); toast((r.lines || []).join(' | ') || 'Done'); renderProjects(el); return r; });
  for (const p of ps) {
    if (p.broken) {
      el.append(h('div', { class: 'proj' }, h('div', { class: 't' }, p.id, ' ', tag('cannot load on this PC', 'bad')), h('div', { class: 'small muted' }, p.file),
        h('div', { class: 'small', style: 'color:var(--bad, #c33);white-space:pre-wrap' }, p.broken)));
      continue;
    }
    const watched = p.access === 'read-only';
    el.append(h('div', { class: 'proj' }, h('div', { class: 't' }, p.name, ' ', h('code', {}, p.id), ' ', tag(p.mode === 'attached' ? 'attached repo' : 'managed repo', 'mut'), watched ? tag('read-only', 'warn') : null),
      h('div', { class: 'small muted' }, `${p.engine} - profile ${p.profile} - base ${p.baseBranch} - test: ${p.test}`), h('div', { class: 'small muted' }, p.repo),
      watched ? null : h('div', { class: 'small muted' }, 'worktrees: ' + p.worktreeDir),
      ...(p.pathProblems ?? []).map((x) => h('div', { class: 'small', style: 'color:var(--bad, #c33)' }, 'Path problem: ' + x)),
      h('div', {}, tag(p.repoReady ? 'git repo ready' : 'not a git repo', p.repoReady ? 'ok' : watched ? 'mut' : 'bad'), p.repoReady ? tag(p.mainClean ? 'main clean' : 'main has changes', p.mainClean ? 'ok' : 'warn') : null,
        watched ? null : [tag(p.paperclipProject ? 'Paperclip project ok' : 'no Paperclip project', p.paperclipProject ? 'ok' : 'bad'), tag(`${p.agents} agents`, p.agents ? 'ok' : 'bad'), tag(`${p.routines} routines (${p.routinesActive} active)`), tag(`${p.openTasks} open tasks`), tag(`${p.worktrees} worktrees`, 'mut')]),
      watched ? h('p', { class: 'small muted' }, 'Watched only: no agents, tasks or merges. Change access to write in config/projects/' + p.id + '.yaml (and make it a git repo) to put a team on it.')
        : h('div', { class: 'gatebar' }, h('button', { onclick: () => run(p.id, 'setup') }, p.mode === 'attached' ? 'Register in Paperclip (repo untouched)' : 'Set up repo + Paperclip project'), h('button', { onclick: () => run(p.id, 'seed') }, 'Create / update agents'), h('button', { onclick: () => run(p.id, 'routines', { enable: false }) }, 'Create routines (paused)'), h('button', { onclick: () => run(p.id, 'routines', { enable: true }) }, 'Create routines and switch on'))));
  }
}

// ================================================================ Ops
export async function renderOps(el) {
  let o; try { o = await get('/studio-api/ops'); } catch (e) { return fail(el, e); }
  clear(el).append(h('h2', {}, 'Operations', h('small', {}, 'backups, audit export, scheduled host jobs')));
  const pass = h('input', { type: 'password', placeholder: 'backup passphrase (12+ characters)', autocomplete: 'off', style: 'width:260px' });
  el.append(h('h3', {}, 'Encrypted backup'), h('p', { class: 'muted small' }, 'Encrypts Paperclip\'s master key, signing key, config and the latest database dump (AES-256-GCM, passphrase-derived key) and proves it restores. The passphrase is used once and never stored here. Without it a backup cannot be restored: keep it somewhere else.'),
    h('div', { class: 'gatebar' }, pass, h('button', { class: 'primary', onclick: async () => { const r = await act(() => post('/studio-api/ops/backup', { passphrase: pass.value })); pass.value = ''; if (r) { toast(`Backup ok: ${r.files.map((f) => f.name).join(', ')}`); renderOps(el); } } }, 'Back up now')));
  el.append(o.backups.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Backup', 'Created', 'Files', 'Size'].map((x) => h('th', {}, x)))), h('tbody', {}, o.backups.map((b) => h('tr', {}, h('td', {}, h('code', {}, b.name)), h('td', {}, `${when(b.createdAt)} (${new Date(b.createdAt).toLocaleString()})`), h('td', {}, b.files.join(', ')), h('td', {}, b.bytes + ' B'))))) : h('p', { class: 'muted' }, 'No backups yet.'));
  el.append(h('h3', {}, 'Audit log'), h('div', {}, tag(o.audit.verdict.ok ? 'hash chain OK' : 'CHAIN BROKEN', o.audit.verdict.ok ? 'ok' : 'bad'), tag(`${o.audit.entries} entries`), o.audit.lastAt ? tag('last ' + when(o.audit.lastAt), 'mut') : null),
    h('div', { class: 'gatebar' }, h('button', { onclick: async () => { const r = await act(() => post('/studio-api/ops/audit-export', {})); if (r) { toast(`Audit: +${r.added} (total ${r.total})`); renderOps(el); } } }, 'Export audit log now')));
  const hj = o.hostJobs; const pass2 = h('input', { type: 'password', placeholder: 'backup passphrase to protect with Windows (DPAPI)', autocomplete: 'off', style: 'width:300px' });
  el.append(h('h3', {}, 'Daily scheduled jobs (Windows Task Scheduler)'), h('div', {}, tag(hj.passphraseStored ? 'passphrase stored (DPAPI)' : 'passphrase not stored', hj.passphraseStored ? 'ok' : 'warn'), hj.tasks.map((x) => tag(`${x.name}: ${x.installed ? 'installed' + (x.next ? ', next ' + x.next : '') : 'not installed'}`, x.installed ? 'ok' : 'mut'))),
    h('div', { class: 'gatebar' }, pass2,
      h('button', { onclick: async () => { const r = await act(() => post('/studio-api/ops/host-jobs', { action: 'set-passphrase', passphrase: pass2.value }), 'Passphrase stored (DPAPI)'); pass2.value = ''; if (r) renderOps(el); } }, 'Store passphrase'),
      h('button', { class: 'primary', onclick: async () => { const r = await act(() => post('/studio-api/ops/host-jobs', { action: 'install' }), 'Daily jobs installed: backup 02:00, audit export 02:30'); if (r) renderOps(el); } }, 'Install daily jobs'),
      h('button', { onclick: async () => { const r = await act(() => post('/studio-api/ops/host-jobs', { action: 'uninstall' }), 'Daily jobs removed'); if (r) renderOps(el); } }, 'Remove daily jobs')));
}

// ================================================================ Report
export async function renderReport(el, project) {
  const body = h('div', {});
  clear(el).append(h('h2', {}, 'Change report'), body);
  try {
    const r = await get('/studio-api/report?project=' + encodeURIComponent(project));
    body.append(...r.text.split('\n').map((line) => h('div', { class: line.startsWith('## ') ? 'rh' : line.includes('DEVIATES') ? 'rbad' : line.startsWith('# ') ? 'rt' : '' }, line || ' ')));
    if (!r.text.trim()) body.append(h('p', { class: 'muted' }, 'No changes recorded yet.'));
  } catch (err) { fail(body, err); }
}
