import { h, $, clear, get, post, toast } from './dom.js';
import { createGraph } from './render.js';
import { renderAccounts } from './accounts.js';
import { renderNewProject, renderUsage, renderUsers } from './pages.js';
import { workspace, renderBrief } from './workspace.js';
import { renderTasks, renderForecast, renderOrg, renderSecurity, renderSkills, renderCosts, renderProjects, renderOps, renderReport } from './tabs.js';

const state = { snap: null, project: new URLSearchParams(location.search).get('project'), tab: 'dashboard', sel: null, pending: new Map() };
const graph = createGraph($('#canvas'), { onFrame: positionOverlay, onSelect: (id) => select(id) });
const ago = (iso) => { if (!iso) return ''; const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 90 ? `${Math.round(s)}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };

// ---- live stream ----
let es = null, streamId = 0, lastUpdate = 0, fetching = false;
async function poll() {
  if (fetching || document.hidden || new URLSearchParams(location.search).has('static') || Date.now() - lastUpdate < 7000) return;
  const id = streamId;
  fetching = true;
  try {
    const s = await get('/studio-api/snapshot?project=' + encodeURIComponent(state.project ?? ''));
    if (id === streamId) { apply(s); setLive(true); }
  } catch { setLive(false); } finally { fetching = false; }
}
setInterval(poll, 4000);
function connect() {
  if (es) es.close();
  const id = ++streamId;
  if (!window.EventSource) { poll(); return; }
  if (new URLSearchParams(location.search).get('static') === '1') { // one-shot (screenshots, printing): no live stream
    get('/studio-api/snapshot' + (state.project ? `?project=${encodeURIComponent(state.project)}` : '')).then((s) => { setLive(true); apply(s); }); return;
  }
  es = new EventSource('/studio-api/stream' + (state.project ? `?project=${encodeURIComponent(state.project)}` : ''));
  es.addEventListener('snapshot', (ev) => { if (id === streamId) { setLive(true); lastUpdate = Date.now(); apply(JSON.parse(ev.data)); } });
  es.onerror = () => setLive(false);
}
function setLive(on) { const l = $('#live'); l.textContent = on ? 'live' : 'reconnecting'; l.className = 'live ' + (on ? 'on' : 'off'); }

function apply(s) {
  if (!s.stats) { setLive(false); $('#banner').hidden = false; $('#banner').textContent = s.error ?? 'Reconnecting'; return; }
  const teamChanged = JSON.stringify(s.flow?.roles) !== JSON.stringify(state.snap?.flow?.roles);
  const changed = state.snap?.project?.id !== s.project?.id;
  state.snap = s;
  $('#company').textContent = s.company;
  drawProject(s);
  $('#messageCto').disabled = !s.flow || s.flow.readOnly;
  $('#messageCto').textContent = s.flow?.pendingCount ? 'Message CTO (' + s.flow.pendingCount + ')' : 'Message CTO';
  const b = $('#banner'); b.hidden = !s.error; if (s.error) b.textContent = 'Paperclip: ' + s.error;
  const st = s.stats;
  clear($('#chips')).append(...[chip('agents', st.agents), chip('running', st.running), chip('open issues', st.openIssues), st.blocked ? chip('blocked', st.blocked, 'err') : null, chip('waiting for you', st.pendingCards, st.pendingCards ? 'warn' : ''), st.error ? chip('errors', st.error, 'err') : null].filter(Boolean));
  graph.setSnapshot(s);
  if (state.tab === 'dashboard') workspace($('#tab-dashboard'), s, goTab);
  else if (changed || (teamChanged && state.tab === 'accounts') || ['org','tasks','forecast','usage','report'].includes(state.tab)) RENDER[state.tab]?.();
  renderCards(); renderDetail();
  if (state.tab === 'routines') renderRoutines();
  if (state.tab === 'activity') renderActivity();
  notifyCards(st.pendingCards);
  const nb = $('#navCards'); nb.hidden = !st.pendingCards; nb.textContent = st.pendingCards;
  if (state.tab === 'approvals') renderApprovals();
  document.title = (st.pendingCards ? `(${st.pendingCards}) ` : '') + 'AI Studio';
}
const chip = (label, n, cls = '') => h('span', { class: 'chip ' + cls }, label + ' ', h('b', {}, n));

// ---- approval cards ----
async function decide(card, decision, noteEl, btn) {
  if (decision === 'approve' && state.pending.get(card.approvalId) !== 'confirm') { // two clicks: an approval is irreversible
    state.pending.set(card.approvalId, 'confirm'); btn.textContent = 'Click again to approve';
    setTimeout(() => { if (state.pending.get(card.approvalId) === 'confirm') { state.pending.delete(card.approvalId); btn.textContent = 'Approve'; } }, 4000); return;
  }
  state.pending.delete(card.approvalId);
  try {
    await post(`/studio-api/approvals/${card.approvalId}/${decision}`, { note: noteEl?.value || undefined });
    toast(decision === 'approve' ? `Approved: ${card.title}.` : `Sent back: ${card.title}`);
    state.snap.cards = state.snap.cards.filter((c) => c.approvalId !== card.approvalId); renderCards();
  } catch (e) { toast(e.message, true); }
}

function cardBody(c, full) {
  const tags = h('div', {}, h('span', { class: 'tag warn' }, c.kind === 'studio-l2-merge' ? 'L2 merge' : c.kind), c.checks.qa ? h('span', { class: 'tag ' + (c.checks.qa === 'pass' ? 'ok' : 'bad') }, 'QA ' + c.checks.qa) : null, c.checks.crossReview ? h('span', { class: 'tag ' + (c.checks.crossReview === 'approved' ? 'ok' : 'warn') }, 'review ' + c.checks.crossReview) : null, c.status === 'revision_requested' ? h('span', { class: 'tag warn' }, 'revision requested') : null);
  if (!full) return tags;
  return h('div', {}, tags, h('div', { class: 'meta' }, [c.issueIdentifier, ago(c.createdAt)].filter(Boolean).join(' - ')),
    c.reasons.length ? h('div', { class: 'small' }, 'Why you: ', c.reasons.join('; ')) : null,
    c.changedPaths.length ? h('div', { class: 'small muted' }, `${c.changedPaths.length} file(s): ${c.changedPaths.slice(0, 6).join(', ')}${c.changedPaths.length > 6 ? ', ...' : ''}`) : null,
    c.summary ? h('pre', {}, c.summary) : null);
}
function buttons(c, noteEl) {
  const a = h('button', { class: 'ok' }, 'Approve'); a.addEventListener('click', () => decide(c, 'approve', noteEl, a));
  const r = h('button', { class: 'bad' }, 'Send back'); r.addEventListener('click', () => decide(c, 'reject', noteEl, r));
  return h('div', { class: 'row' }, a, r);
}
let cardSig = '';
function renderCards() {
  const cards = state.snap?.cards ?? [];
  const sig = JSON.stringify(cards.map((c) => [c.approvalId, c.status])) + state.sel;
  if (sig === cardSig) return; cardSig = sig;
  $('#cardCount').textContent = cards.length || '';
  const box = clear($('#cards'));
  if (!cards.length) box.append(h('p', { class: 'muted small' }, 'Nothing needs your decision.'));
  for (const c of cards) {
    const note = h('input', { placeholder: 'note for the team (optional)' });
    box.append(h('div', { class: 'card' + (state.sel === 'card:' + c.approvalId ? ' sel' : ''), id: 'cardbox-' + c.approvalId, onclick: () => select('card:' + c.approvalId) }, h('div', { class: 't' }, c.title), cardBody(c, true), note, buttons(c, note)));
  }
  // compact copies pinned to their place on the graph
  const ov = $('#overlay'); const have = new Set();
  for (const c of cards.slice(0, 6)) {
    have.add(c.approvalId); let el = ov.querySelector(`[data-id="${c.approvalId}"]`);
    if (!el) { el = h('div', { class: 'gcard', 'data-id': c.approvalId }, h('div', { class: 't' }, c.title), cardBody(c, false), buttons(c, null)); ov.append(el); }
  }
  for (const el of [...ov.children]) if (!have.has(el.dataset.id)) el.remove();
}
function positionOverlay(screen) {
  for (const el of $('#overlay').children) { const p = screen.get('card:' + el.dataset.id); if (p) { el.style.left = p.x + 'px'; el.style.top = (p.y - 22) + 'px'; el.style.display = ''; } else el.style.display = 'none'; }
}

// ---- selection detail ----
function select(id) {
  state.sel = id; graph.select(id); renderDetail();
  if (id?.startsWith('card:')) document.getElementById('cardbox-' + id.slice(5))?.scrollIntoView({ block: 'nearest' });
}
function renderDetail() {
  const box = clear($('#detail')); const s = state.snap; const n = s?.nodes.find((x) => x.id === state.sel);
  if (!n) { box.append(h('span', { class: 'muted' }, 'Click a department, agent, issue or card.')); return; }
  box.append(h('div', {}, h('b', {}, n.label), ' ', h('span', { class: 'tag' }, n.kind), h('span', { class: 'tag ' + ({ running: 'ok', error: 'bad', waiting: 'warn' }[n.status] || 'mut') }, n.status)));
  if (n.sub) box.append(h('div', { class: 'small muted' }, n.sub));
  if (n.account) box.append(h('div', { class: 'small' }, 'account: ', h('code', {}, n.account)));
  if (n.kind === 'department') {
    const ag = s.nodes.filter((x) => x.kind === 'agent' && x.department === n.department);
    box.append(h('div', { class: 'small' }, ag.length ? ag.map((a) => h('div', {}, h('i', { class: 'dot ' + a.status }), a.label, a.account ? h('span', { class: 'muted' }, '  ' + a.account) : null)) : 'no agents in this project'));
  }
  if (n.kind === 'agent' && n.ref) loadAgentHistory(box, n.ref);
  if (n.kind === 'issue') box.append(h('div', { class: 'small' }, s.edges.filter((e) => e.to === n.id || e.from === n.id).map((e) => h('div', {}, e.kind, ': ', e.from === n.id ? e.to : e.from))));
}

async function loadAgentHistory(box, id) {
  const holder = h('div', { class: 'small muted' }, 'loading history...'); box.append(holder);
  try {
    const r = await fetch('/studio-api/agent-history?project=' + encodeURIComponent(state.project ?? '') + '&agent=' + encodeURIComponent(id)).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    holder.replaceWith(h('div', { class: 'small' },
      h('h4', {}, 'Doing now'), r.now.length ? r.now.map((t) => h('div', {}, h('code', {}, t.identifier), ' ', t.title, ' ', h('span', { class: 'tag mut' }, t.status))) : h('div', { class: 'muted' }, 'idle'),
      h('h4', {}, 'Done / recent runs'), r.history.length ? r.history.map((x) => h('div', {}, h('time', { class: 'muted' }, ago(x.at)), ' ', h('span', { class: 'tag ' + ({ succeeded: 'ok', failed: 'bad', running: 'ok' }[x.status] || 'mut') }, x.status), ' ', x.identifier ? h('code', {}, x.identifier) : '', ' ', x.title ?? '', x.error ? h('div', { class: 'muted' }, x.error) : '')) : h('div', { class: 'muted' }, 'no runs yet'),
      h('h4', {}, 'Next in its department'), r.next.length ? r.next.map((x) => h('div', {}, h('code', {}, x.id), ' ', x.title, ' ', h('span', { class: 'tag ' + (x.ready ? 'ok' : 'mut') }, x.ready ? 'ready' : 'waits for ' + x.waitingFor.join(', ')))) : h('div', { class: 'muted' }, 'nothing queued')));
  } catch (e) { holder.textContent = 'history unavailable: ' + e.message; }
}

// ---- tabs ----
function renderRoutines() {
  const el = clear($('#tab-routines')); const rs = state.snap?.routines ?? [];
  el.append(h('h2', {}, 'Scheduled routines', h('small', {}, 'created paused: resume the ones you want; each run spends quota')));
  if (!rs.length) { el.append(h('p', { class: 'muted' }, 'None yet. Run: pnpm seed-routines -- --project ' + (state.project ?? '<id>'))); return; }
  el.append(h('table', {}, h('thead', {}, h('tr', {}, ['Routine', 'Agent', 'Schedule (cron)', 'State', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rs.map((r) => h('tr', {}, h('td', {}, r.title), h('td', {}, r.assignee ?? '-'), h('td', {}, r.schedule ? h('code', {}, r.schedule) : h('span', { class: 'muted' }, 'manual')),
    h('td', {}, h('span', { class: 'tag ' + (r.status === 'active' ? 'ok' : 'mut') }, r.status)),
    h('td', {}, h('button', { onclick: async () => { try { await post(`/studio-api/routines/${r.id}/status`, { status: r.status === 'active' ? 'paused' : 'active' }); toast('Updated'); } catch (e) { toast(e.message, true); } } }, r.status === 'active' ? 'Pause' : 'Resume')))))));
}
function renderActivity() {
  const el = clear($('#tab-activity')); el.append(h('h2', {}, 'Recent activity'));
  for (const a of state.snap?.activity ?? []) el.append(h('div', { class: 'act' }, h('time', {}, ago(a.at)), a.text));
}
const projectsList = () => state.snap?.projects ?? [];
const RENDER = {
  accounts: () => renderAccounts($('#tab-accounts'), false, state.project), routines: renderRoutines, activity: renderActivity,
  dashboard: () => state.snap && workspace($('#tab-dashboard'), state.snap, goTab), brief: () => renderBrief($('#tab-brief'), state.project, goTab), tasks: () => renderTasks($('#tab-tasks'), state.project),
  forecast: () => renderForecast($('#tab-forecast'), state.project), org: () => renderOrg($('#tab-org'), state.project), security: () => renderSecurity($('#tab-security'), projectsList().filter((p) => p.id === state.project)),
  skills: () => renderSkills($('#tab-skills')), costs: () => renderCosts($('#tab-costs')), projects: () => renderProjects($('#tab-projects')), ops: () => renderOps($('#tab-ops')),
  report: () => renderReport($('#tab-report'), state.project, projectsList()),
  // Paperclip's own UI, same origin (the console proxies it), loaded once and kept alive
  approvals: () => renderApprovals(), usage: () => renderUsage($('#tab-usage'), state.project), users: () => renderUsers($('#tab-users'), me),
  newproject: () => renderNewProject($('#tab-newproject'), { onCreated: (r) => { pickProject(r.id); } }),
  paperclip: () => { const box = $('#tab-paperclip'); if (!box.firstChild) box.append(h('iframe', { src: '/?paperclip=1', title: 'Paperclip' })); },
};
const TITLES = { brief: 'Brief & references', graph: 'Studio view', dashboard: 'Overview', tasks: 'Tasks', approvals: 'Approvals', forecast: 'Timeline & ETA', org: 'Team', report: 'Change report', routines: 'Routines', accounts: 'Accounts & models', usage: 'Usage & budget', skills: 'Skills', security: 'Security', activity: 'Activity', projects: 'All projects', newproject: 'New project', ops: 'Backup & audit', users: 'Users & access', paperclip: 'Paperclip (advanced)' };
function goTab(name) { if (!TITLES[name]) return; state.tab = name;
  for (const x of document.querySelectorAll('#nav a')) x.classList.toggle('on', x.dataset.tab === name);
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.id === 'tab-' + name);
  $('#crumbPage').textContent = TITLES[name]; $('#modes').style.display = name === 'graph' ? '' : 'none';
  RENDER[name]?.(); }
for (const a of document.querySelectorAll('#nav a')) a.addEventListener('click', () => goTab(a.dataset.tab));
for (const b of document.querySelectorAll('#modes button')) b.addEventListener('click', () => { graph.setMode(b.dataset.mode); for (const x of document.querySelectorAll('#modes button')) x.classList.toggle('on', x === b); });
function pickProject(id) {
  $('#projectMenu').hidden = true;
  const url = new URL(location.href); url.searchParams.set('project', id); url.searchParams.set('tab', 'dashboard');
  history.replaceState(null, '', url);
  state.project = id; state.snap = null; state.sel = null;
  clear($('#tab-dashboard')); goTab('dashboard'); connect();
}
function drawProject(s) {
  const cur = s.project;
  if (cur) state.project = cur.id;
  $('#pname').textContent = cur?.name ?? 'No project yet'; $('#crumbProject').textContent = cur?.name ?? 'No project';
  $('#pmeta').textContent = cur ? [cur.engine, cur.engineVersion].filter(Boolean).join(' ') || cur.profile : 'create one to start';
  const m = clear($('#projectMenu'));
  for (const p of s.projects) m.append(h('div', { class: 'item' + (p.id === cur?.id ? ' on' : ''), onclick: () => pickProject(p.id) }, p.name, h('small', {}, p.id)));
  m.append(h('hr'), h('div', { class: 'item', onclick: () => { m.hidden = true; goTab('newproject'); } }, '+ New project'), h('div', { class: 'item', onclick: () => { m.hidden = true; goTab('projects'); } }, 'All projects'));
}
$('#projectBtn').addEventListener('click', (e) => { e.stopPropagation(); const m = $('#projectMenu'); m.hidden = !m.hidden; });
document.addEventListener('click', () => { $('#projectMenu').hidden = true; });
$('#messageCto').addEventListener('click', () => {
  goTab('dashboard');
  const text = $('#tab-dashboard .chat textarea');
  if (text) { text.closest('.chat').scrollIntoView({ block: 'center' }); text.focus({ preventScroll:true }); }
});
let me = null;
get('/studio-api/me').then((r) => { me = r.user; if (r.auth) { $('#me').textContent = me.name + ' (' + me.role + ')'; } else { $('#me').textContent = 'local mode'; $('#logout').hidden = true; } }).catch(() => {});
$('#logout').addEventListener('click', async () => { await fetch('/studio-api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); location.replace('/studio/login'); });
function renderApprovals() {
  const el = clear($('#tab-approvals')); const cards = state.snap?.cards ?? [];
  el.append(h('div', { class: 'pagehead' }, h('div', {}, h('h2', {}, 'Approvals'), h('p', {}, 'Decisions that only you can make. Everything else runs on its own.'))));
  if (!cards.length) return el.append(h('div', { class: 'panel' }, h('p', { class: 'muted' }, 'Nothing needs your decision.')));
  for (const c of cards) { const note = h('input', { placeholder: 'note for the team (optional)', style: 'width:100%;margin:8px 0' }); el.append(h('div', { class: 'panel' }, h('h3', {}, c.title), cardBody(c, true), note, buttons(c, note))); }
}
// deep links: ?static=1 (no live stream) &project=demo&mode=2d|25d|3d&tab=<any tab name>
// A card arriving while the page is open: browser notification (if allowed) and a title counter.
let lastCards = -1;
function notifyCards(n) {
  if (lastCards >= 0 && n > lastCards && 'Notification' in window && Notification.permission === 'granted') new Notification('AI Studio: waiting for you', { body: `${n} decision(s) need the Client` });
  lastCards = n;
}
const q = new URLSearchParams(location.search);
const startMode = ['2d', '25d', '3d'].includes(q.get('mode')) ? q.get('mode') : '25d';
graph.setMode(startMode);
for (const x of document.querySelectorAll('#modes button')) x.classList.toggle('on', x.dataset.mode === startMode);
connect();
{
  const startTab = q.get('tab') && TITLES[q.get('tab')] ? q.get('tab') : 'dashboard';
  const wait = setInterval(() => { if (state.snap) { clearInterval(wait); goTab(startTab); } }, 150);
}
