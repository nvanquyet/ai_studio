import { h, clear, post, get, toast } from './dom.js';
import { renderTaskDetail } from './tabs.js';

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const tag = (s) => h('span', { class: 'tag ' + (['running','merged','done'].includes(s) ? 'ok' : ['blocked','error','quota'].includes(s) ? 'bad' : 'mut') }, s.replaceAll('_',' '));
const label = (s) => h('div', { class: 'eyebrow' }, s);
const meter = (title, val, text) => h('section', { class: 'meter' }, label(title),
  h('strong', {}, val == null ? '—' : val + '%'), h('div', { class: 'bar' }, h('i', { style: 'width:' + (val ?? 0) + '%' })), h('small', {}, text));
const act = async (project, action, body = {}) => {
  try { await post('/studio-api/flow/' + action, { project, ...body }); return true; }
  catch (err) { toast(err.message, true); return false; }
};

export function upload(target, onLoad) {
  return h('input', { type: 'file', accept: '.md,.markdown,.txt', onchange: async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    if (file.size > 900000) return toast('File exceeds 900 KB', true);
    target.value = await file.text();
    onLoad?.(target.value);
  } });
}

export async function renderBrief(el, project, go) {
  clear(el);
  const wrap = h('section', { class: 'briefsheet' }, label('Phase 0 · Client input'), h('h2', {}, 'Brief & references'));
  el.append(wrap);
  try {
    const data = await get('/studio-api/flow/brief?project=' + encodeURIComponent(project));
    const inputs = {};
    for (const [key, name] of [['brief','Master Prompt'],['gdd','Game design document'],['reference','Reference notes & links']]) {
      const area = h('textarea', { rows: key === 'gdd' ? 10 : 5, placeholder: 'Paste text or load a Markdown or text file', 'aria-label': name });
      area.value = data[key];
      inputs[key] = area;
      wrap.append(h('div', { class: 'panel' }, h('div', { class: 'spread' }, h('h3', {}, name), upload(area)), area));
    }
    wrap.append(h('button', { class: 'primary', onclick: async () => {
      if (await act(project, 'brief', Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])))) {
        toast('Saved to this project’s flow'); go('dashboard');
      }
    } }, 'Save project input'));
  } catch (err) { toast(err.message, true); }
}

// Lay out the DAG by dependency depth. Keep stable positions during status changes.
function dependencies(items, select) {
  const depth = new Map(), rows = new Map(), points = new Map();
  const byId = new Map(items.map((x) => [x.id,x]));
  function rank(id) {
    if (depth.has(id)) return depth.get(id);
    depth.set(id,0);
    const x = byId.get(id);
    const level = Math.max(0, ...x.after.filter((a) => byId.has(a)).map((a) => rank(a) + 1));
    depth.set(id, level);
    return level;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const map = h('div', { class: 'dag' }, svg);
  for (const x of items) {
    const col = rank(x.id), row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    const left = col * 239, top = row * 92;
    points.set(x.id, [left, top]);
    map.append(h('button', { class: 'node ' + x.status, title: x.title, style: 'left:' + left + 'px;top:' + top + 'px', onclick: () => select(x) },
      h('small', {}, x.identifier ?? x.id, ' · ', x.status.replaceAll('_',' ')), h('span', {}, x.title)));
  }
  for (const x of items) for (const id of x.after) {
    if (!points.has(id)) continue;
    const [a,b] = points.get(id), [c,d] = points.get(x.id);
    const line = document.createElementNS(ns,'path');
    line.setAttribute('d', 'M' + (a + 195) + ',' + (b+38) + ' C' + (a+222) + ',' + (b+38) + ' ' + (c-22) + ',' + (d+38) + ' ' + c + ',' + (d+38));
    svg.append(line);
  }
  map.style.width = ((Math.max(0,...depth.values()) + 1) * 239 - 42) + 'px';
  map.style.height = (Math.max(1,...rows.values()) * 92) + 'px';
  return h('div', { class: 'dagwrap' }, map);
}

export function workspace(el, snap, go) {
  const project = snap.project?.id, f = snap.flow;
  if (!project) return clear(el).append(h('button', { class: 'primary', onclick: () => go('newproject') }, 'Create your first project'));
  if (!f) return clear(el).append(h('p', {}, snap.error ?? 'Connecting…'));
  if (el.dataset.project !== project || !el.firstChild) {
    clear(el); el.dataset.project = project;
    const input = h('textarea', { rows: 3, maxlength: 6000, disabled: f.readOnly, 'aria-label': 'Message CTO', placeholder: 'Ask a question or change the work in progress…' });
    const send = h('button', { class: 'primary', disabled:f.readOnly, onclick: async () => {
      const text = input.value;
      if (!text.trim()) return;
      send.disabled = true;
      if (await act(project,'intent',{ text })) {
        if (input.value === text) input.value = '';
        toast('Message saved for the CTO');
      }
      send.disabled = false;
    } }, 'Send to CTO');
    input.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) { event.preventDefault(); send.click(); }
    });
    const slot = (id) => h('div', { id });
    el.append(slot('overviewTitle'),slot('meters'),slot('clientGate'),slot('checkResult'),
      h('div', { class: 'projectGrid' },
        h('div', {}, slot('roadmap'),slot('inspect'),slot('teamLive')),
        h('div', {}, h('section', { class: 'panel chat' }, h('h3', {}, 'CTO Agent'),slot('messages'),input,send,slot('chatHint')),slot('resources'),slot('events'))));
  }
  const fill = (id,...parts) => clear(el.querySelector('#' + id)).append(...parts.flat().filter(Boolean));
  const phase = f.phases.find((x) => x.phase === f.phase);
  const done = f.tasks.filter((x) => x.status === 'done').length;
  const action = h('button', { class: f.running ? 'bad' : 'primary', disabled: f.readOnly, onclick: async () => {
    if (!f.running && !f.ready) return go('brief');
    action.disabled = true;
    const ok = await act(project, f.running ? 'pause' : 'start');
    if (ok) toast(f.running ? 'Project paused' : 'CTO started');
    action.disabled = false;
  } }, f.running ? 'Pause' : f.ready ? 'Start' : 'Add brief');
  fill('overviewTitle', h('div', { class: 'spread projectTitle' }, h('div', {}, label('Phase ' + f.phase + ' / 5 · ' + (f.finished ? 'Release ready' : f.running ? 'Running' : 'Paused')), h('h2', {}, snap.project.name)),
    h('div', { class: 'actions' }, h('button', { onclick: () => go('brief') }, 'Brief & references'), h('button', { onclick: () => go('accounts') }, 'Configure team'),
      f.readOnly ? null : h('button', { onclick: async (ev) => {
        ev.target.disabled = true;
        try { const box = h('section', { class: 'panel' }); renderChecks(box, await post('/studio-api/flow/check', { project })); fill('checkResult', box); }
        catch (e) { toast(e.message, true); }
        ev.target.disabled = false;
      } }, 'Check'), action)));
  fill('meters', meter('Overall · to ship', f.overall, '5 production phases · equal weight'),
    meter(phase ? 'Phase ' + f.phase : 'Phase 0 · Intake', phase?.percent, phase ? phase.done + ' of ' + phase.total + ' merged' : f.ready ? 'Brief and GDD loaded' : 'Waiting for project input'),
    meter('Issued batch', f.tasks.length ? Math.round(done / f.tasks.length * 1000) / 10 : null, done + ' of ' + f.tasks.length + ' issues done'));
  fill('clientGate', f.autoPaused && h('p', { class: 'notice' }, 'Auto-paused by the loop breaker: ' + f.autoPaused + ' · fix the cause, then Check and Start.'),
    (f.parked ?? []).length ? h('div', { class: 'notice' }, h('b', {}, 'Parked cards (no more runs until you send a message): '), f.parked.map((x) => h('div', { class: 'small' }, x.identifier + ' · ' + x.why))) : null,
    Object.keys(f.down ?? {}).length ? h('p', { class: 'notice' }, 'Accounts out: ' + Object.entries(f.down).map(([a, w]) => a + ' (' + w + ')').join(', ')) : null,
    f.error && h('p', { class: 'notice' }, f.error),
    f.gate && h('div', { class: 'notice spread' }, f.gate.title, h('button', { onclick: async () => {
      if (confirm('Authorize this action? ' + f.gate.title)) await act(project,'grant',{ key: f.gate.key });
    } }, 'Authorize'), h('button', { onclick: () => act(project,'pause') }, 'Pause')));
  const select = (x) => {
    fill('inspect');
    const box = h('section', { class: 'panel detailbox' });
    fill('inspect', box);
    if (x.issue) renderTaskDetail(box,project,x.issue,() => fill('inspect'));
    else box.append(h('h3', {}, x.title), h('p', {}, x.body), h('small', {}, 'Depends on ' + (x.after.join(', ') || 'no prior tasks')));
    box.scrollIntoView({ block: 'nearest' });
  };
  const old = el.querySelector('.dagwrap');
  const batch = f.tasks.filter((x) => !f.nodes.some((n) => n.issue === x.id));
  fill('roadmap',h('section', { class: 'panel' },h('div', { class: 'spread' },h('h3', {},'Production flow'),h('button', { class: 'link', onclick: () => go('tasks') },'Open board →')),
    h('div', { class: 'phaseRail' }, f.phases.map((p) => h('div', { class: p.phase === f.phase ? 'current' : '' }, 'P' + p.phase, h('small', {}, p.done + ' / ' + p.total)))),
    f.nodes.length ? dependencies(f.nodes, select) : h('p', { class: 'muted' }, f.running ? 'CTO is preparing the roadmap…' : 'Start to plan the work from prototype through release.'),
    batch.map((x) => h('button', { class: 'legacy', onclick: () => select({ ...x, issue: x.id }) }, h('code', {}, x.identifier), h('span', {}, x.title.replace(/\s\[\d{10}\]$/,'')),tag(x.status))),
    f.tasks.filter((t) => t.error).map((t) => h('p', { class: 'notice' }, t.identifier + ' · ' + t.error))));
  const fresh = el.querySelector('.dagwrap');
  if (old && fresh) { fresh.scrollLeft = old.scrollLeft; fresh.scrollTop = old.scrollTop; }
  fill('chatHint', h('div', { class:'small muted' }, f.readOnly ? 'Read-only project' : f.running
    ? 'Ctrl + Enter to send · The CTO reviews changes before the next merge.'
    : 'Messages are saved while paused. The CTO replies after Start.'));
  fill('messages',f.chat.length ? f.chat.map((x) => h('div', { class: 'bubble' }, h('small', {}, x.who + ' · ' + time(x.at) + (x.who === 'Client' ? x.pending ? f.running ? ' · Pending' : ' · Queued for Start' : ' · Reviewed' : '')), h('div', {}, x.text))) :
    h('p', { class:'muted' }, 'Send a priority or a change to the CTO. The reply and plan updates appear here.'),
    f.busy ? tag(f.busy + ' running') : f.pending && f.chat.length ? tag(f.running ? 'queued' : 'queued for Start') : null);
  const messages = el.querySelector('#messages');
  const latest = f.chat.at(-1)?.id ?? '';
  if (messages.dataset.latest !== latest) { messages.scrollTop = messages.scrollHeight; messages.dataset.latest = latest; }
  fill('resources',h('section', { class:'panel' }, h('h3', {}, 'Account usage'),(snap.usage?.accounts ?? []).map((a) => {
    const tokens = a.tokens + (f.tokens[a.id] ?? 0);
    const windows = snap.balances?.[a.id] ?? [];
    const remaining = windows.length ? windows.map((w) => w.name + ' · ' + w.remaining + '% left').join(' / ') : a.limits.monthlyTokens ? Math.max(0, a.limits.monthlyTokens - tokens).toLocaleString() + ' left in budget' : 'Provider balance unavailable';
    return h('div', { class: 'balance' },h('div', { class: 'spread' },h('b', {}, a.id),h('span', {},tokens.toLocaleString() + ' tokens')),
      h('small', {}, f.quota[a.id] > Date.now() ? 'Quota · retry ' + time(f.quota[a.id]) : remaining));
  })));
  fill('events',h('section', { class:'panel' },h('h3', {}, 'Activity'),f.log.slice(-8).reverse().map((l) => h('div', { class: 'event' },time(l.slice(0,24)),' · ',l.slice(25))),
    snap.activity.slice(0,5).map((a) => h('div', { class:'event' },time(a.at),' · ',a.text))));
  fill('teamLive', h('section', { class:'panel' }, h('h3', {},'Team activity'), h('div',{ class:'people' }, f.roles.flatMap((r) => {
    const agents = snap.nodes.filter((x) => x.kind === 'agent' && x.department === r.role);
    return (agents.length ? agents : [{ label: r.role, status: 'idle' }]).map((a) => h('div', { class:'spread' },
      h('span', {}, a.label), tag(!r.active ? 'deferred' : f.busy === r.role ? 'running' : f.quota[r.account] > Date.now() ? 'quota' : a.status)));
  }))));
}

const good = 'color:var(--ok, #2a7)'; const bad = 'color:var(--bad, #c33)';
/** Preflight result (the same check that gates Start). */
function renderChecks(el, r) {
  clear(el).append(h('h4', { style: r.ok ? good : bad }, r.ok ? 'READY to Start' : `${r.errors.length} blocking problem(s)`, ` · ${r.warnings.length} warning(s)`),
    h('table', {}, h('tbody', {}, r.checks.map((c) => h('tr', {},
      h('td', { style: c.ok ? good : c.level === 'error' ? bad : '' }, c.ok ? 'OK' : c.level === 'error' ? 'FAIL' : 'WARN'),
      h('td', { class: 'small muted' }, c.group), h('td', { class: 'small' }, c.label), h('td', { class: 'small' }, c.detail, !c.ok && c.fix ? h('div', { class: 'muted' }, 'Fix: ' + c.fix) : null))))),
    r.report ? h('p', { class: 'small muted' }, 'Saved: ' + r.report) : null);
}
