// Pages: New project wizard, Usage & budget, Users & access.
import { upload } from './workspace.js';
import { renderLayoutWizard } from './layout.js';
import { h, clear, get, post, toast } from './dom.js';

const usd = (n) => '$' + (n ?? 0).toFixed(n >= 100 ? 0 : 2);
const num = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + ' M' : n >= 1e3 ? (n / 1e3).toFixed(1) + ' k' : String(n ?? 0));
const bar = (pct) => h('div', { class: 'bar' }, h('i', { class: pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : '', style: `width:${Math.min(100, pct ?? 0)}%` }));
const field = (label, input, hint) => h('div', { class: 'field' }, h('label', {}, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
// Same rule as the config schema's project id (a letter first, 2-32 chars).
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 32).replace(/-+$/, '');

// ================================================================ New project wizard
export async function renderNewProject(el, { onCreated }) {
  clear(el).append(h('p', { class: 'muted' }, 'Loading...'));
  let cat;
  try { cat = await get('/studio-api/engines'); } catch (e) { return clear(el).append(h('p', { class: 'muted' }, 'Could not load: ' + e.message)); }
  const s = { mode: 'create', step: 0, name: '', id: '', idTouched: false, brief: '', engine: 'unity', version: '', mcp: new Set(), customMcp: [], test: '', testTouched: false, gddText: '', gddName: '', reference: '', profile: 'production', root: 'projects',
    repo: '', access: 'write', insp: null };
  const eng = () => cat.engines.find((e) => e.id === s.engine);
  const STEPS = ['Basics', 'Engine & tools', 'Design docs', 'Review'];

  function draw() {
    clear(el);
    el.append(h('div', { class: 'pagehead' }, h('div', {}, h('h2', {}, 'New project'), h('p', {}, 'A project is one game: its own repo, agents, tasks, budget and dashboard. The repo can live anywhere on this PC; the studio only coordinates it.'))));
    el.append(h('div', { class: 'choices', style: 'margin-bottom:12px' },
      h('div', { class: 'choice' + (s.mode === 'create' ? ' on' : ''), onclick: () => { s.mode = 'create'; draw(); } }, h('b', {}, 'Create a new repo'), h('small', {}, 'scaffold + git init')),
      h('div', { class: 'choice' + (s.mode === 'layout' ? ' on' : ''), onclick: () => { s.mode = 'layout'; draw(); } }, h('b', {}, 'Studio layout (Unity)'), h('small', {}, 'ROOT/{Project, Modeling, UI-UX, Screenshots, Reports}; recommended')),
      h('div', { class: 'choice' + (s.mode === 'attach' ? ' on' : ''), onclick: () => { s.mode = 'attach'; draw(); } }, h('b', {}, 'Attach an existing folder'), h('small', {}, 'a game you already have; nothing is written into it'))));
    if (s.mode === 'attach') { el.append(h('div', { class: 'panel' }, attach())); return; }
    if (s.mode === 'layout') { const box = h('div'); el.append(box); renderLayoutWizard(box, { onCreated }); return; }
    el.append(h('div', { class: 'steps' }, STEPS.map((t, i) => h('span', { class: i === s.step ? 'on' : '' }, `${i + 1}. ${t}`))));
    const body = [basics, engine, docs, review][s.step]();
    el.append(h('div', { class: 'panel' }, body));
  }

  function attach() {
    const repo = h('input', { value: s.repo, placeholder: 'full path of the game folder, e.g. D:\\Games\\HoleFit', style: 'flex:1' });
    repo.addEventListener('input', () => { s.repo = repo.value; s.insp = null; });
    const access = h('select', {}, [['write', 'Agents work on it (needs a git repo)'], ['read-only', 'Watch only (no agents, no merges)']].map(([v, t]) => h('option', { value: v, selected: v === s.access }, t)));
    access.addEventListener('change', () => { s.access = access.value; s.insp = null; draw(); });
    const inspect = h('button', {}, 'Check folder');
    inspect.addEventListener('click', async () => {
      inspect.disabled = true;
      try { s.insp = await post('/studio-api/projects/inspect', { repo: s.repo, access: s.access }); if (!s.idTouched) { s.id = s.insp.suggestedId; s.name = s.name || s.insp.suggestedName; } s.test = s.insp.testCommand; s.testTouched = false; }
      catch (err) { toast(err.message, true); }
      draw();
    });
    const out = [h('h3', {}, 'Attach an existing folder'), h('p', { class: 'muted small' }, 'Registers the folder as a project. Only config/projects/<id>.yaml is written (and, if the folder is under no known workspace root, its parent becomes one on this PC). The studio never runs git init, never adds files and never commits in an attached folder.'),
      h('div', { class: 'row', style: 'display:flex;gap:8px;align-items:center' }, repo, inspect), field('Access', access)];
    const i = s.insp;
    if (i) {
      const rows = [['Git', i.isGit ? `yes, branch ${i.branch ?? '(detached)'}${i.clean === false ? ' - has uncommitted changes' : ''}` : 'no'],
        ['Engine', `${i.engine}${i.engineVersion ? ' ' + i.engineVersion : ''}${i.engineDir ? ' (in ' + i.engineDir + '/)' : ''}`],
        ['Workspace root', i.root ? `${i.root.name} = ${i.root.dir}${i.root.isNew ? ' (will be added)' : ''}` : '-'],
        ['Agent docs', [i.hasAgentDocs.claudeMd ? 'CLAUDE.md' : null, i.hasAgentDocs.agentsMd ? 'AGENTS.md' : null].filter(Boolean).join(', ') || 'none']];
      out.push(h('table', {}, h('tbody', {}, rows.map(([k, v]) => h('tr', {}, h('td', { class: 'muted' }, k), h('td', {}, v))))));
      for (const p of i.problems) out.push(h('p', { class: 'small', style: 'color:var(--bad, #c33)' }, p));
      for (const n of i.notes) out.push(h('p', { class: 'small muted' }, n));
      if (!i.problems.length) {
        const name = h('input', { value: s.name }); name.addEventListener('input', () => { s.name = name.value; });
        const id = h('input', { value: s.id }); id.addEventListener('input', () => { s.idTouched = true; s.id = id.value; });
        const test = h('input', { value: s.test }); test.addEventListener('input', () => { s.test = test.value; s.testTouched = true; });
        const prof = h('select', {}, cat.profiles.map((p) => h('option', { value: p, selected: p === s.profile }, p))); prof.addEventListener('change', () => { s.profile = prof.value; });
        const btn = h('button', { class: 'primary' }, 'Attach project');
        btn.addEventListener('click', async () => {
          if (!s.name.trim() || !ID_RE.test(s.id)) return toast('Give a name and a valid id (2-32 chars: a-z, 0-9, dash; starts with a letter).', true);
          btn.disabled = true; btn.textContent = 'Attaching...';
          try { const r = await post('/studio-api/projects/attach', { id: s.id, name: s.name.trim(), repo: i.repo, profile: s.profile, access: s.access, testCommand: s.test }); toast('Project attached'); onCreated(r); }
          catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Attach project'; }
        });
        out.push(h('div', { class: 'row2' }, field('Project name', name), field('Project id', id)),
          s.access === 'write' ? h('div', { class: 'row2' }, field('QA test command', test, 'Runs in the task worktree before review.'), field('Departments to staff', prof)) : null,
          h('div', { class: 'actions' }, btn));
      }
    }
    return h('div', {}, out);
  }
  const nav = (next, nextLabel = 'Next', ok = true) => h('div', { class: 'actions' },
    s.step > 0 ? h('button', { onclick: () => { s.step--; draw(); } }, 'Back') : null,
    h('button', { class: 'primary', disabled: !ok, onclick: next }, nextLabel));

  function basics() {
    const name = h('input', { value: s.name, placeholder: 'e.g. Gem Dig 2' });
    const id = h('input', { value: s.id, placeholder: 'gem-dig-2' });
    name.addEventListener('input', () => { s.name = name.value; if (!s.idTouched) { s.id = slug(s.name); id.value = s.id; } });
    id.addEventListener('input', () => { s.idTouched = true; s.id = id.value; });
    const brief = h('textarea', { placeholder: 'One paragraph: what is the game, who plays it, what makes it fun. Agents read this first.' }); brief.value = s.brief;
    brief.addEventListener('input', () => { s.brief = brief.value; });
    const root = h('select', {}, Object.entries(cat.roots ?? { projects: '' }).map(([k, v]) => h('option', { value: k, selected: k === s.root }, `${k}  (${v})`)));
    root.addEventListener('change', () => { s.root = root.value; });
    return h('div', {}, field('Project name', name), field('Project id', id, 'Lowercase letters, digits and dashes, starting with a letter. Becomes the repo folder name.'),
      field('Create the repo under', root, 'projects = the studio\'s own projects folder; other entries are workspace roots of this PC (data/roots.yaml).'), field('Master Prompt', brief), field('Upload Master Prompt', upload(brief, (text) => { s.brief = text; })),
      nav(() => { if (!s.name.trim() || !ID_RE.test(s.id)) return toast('Give a name and a valid id (2-32 chars: a-z, 0-9, dash; starts with a letter).', true); s.step = 1; draw(); }));
  }

  function engine() {
    const e = eng();
    if (!s.version) s.version = e.versions[0] ?? '';
    if (!s.testTouched) s.test = e.testCommand;
    const choices = h('div', { class: 'choices' }, cat.engines.map((x) => h('div', { class: 'choice' + (x.id === s.engine ? ' on' : ''), onclick: () => { s.engine = x.id; s.version = x.versions[0] ?? ''; s.mcp = new Set(x.mcps.map((m) => m.id)); s.testTouched = false; draw(); } }, h('b', {}, x.label), h('small', {}, x.versions.length ? x.versions.join(' / ') : 'any'))));
    const ver = h('input', { value: s.version, list: 'vers', placeholder: 'type or pick a version' }); ver.addEventListener('input', () => { s.version = ver.value; });
    const vlist = h('datalist', { id: 'vers' }, e.versions.map((v) => h('option', { value: v })));
    const test = h('input', { value: s.test }); test.addEventListener('input', () => { s.test = test.value; s.testTouched = true; });
    const mcps = h('div', {}, e.mcps.length ? e.mcps.map((m) => h('label', { class: 'row', style: 'display:flex;gap:8px;margin:6px 0;align-items:flex-start' },
      h('input', { type: 'checkbox', checked: s.mcp.has(m.id), onchange: (ev) => { ev.target.checked ? s.mcp.add(m.id) : s.mcp.delete(m.id); } }), h('span', {}, h('b', {}, m.label), ' ', h('code', {}, m.url ?? m.command ?? ''), h('div', { class: 'small muted' }, m.note)))) : h('p', { class: 'muted small' }, 'No preset for this engine. Add the MCP server you use below.'));
    const custom = h('div', {}, s.customMcp.map((m, i) => h('div', { class: 'row', style: 'display:flex;gap:8px;margin:6px 0' },
      h('input', { placeholder: 'name', value: m.name, oninput: (ev) => { m.name = ev.target.value; } }),
      h('input', { placeholder: 'http URL  or  command', style: 'flex:1', value: m.url || m.command || '', oninput: (ev) => { const v = ev.target.value; if (/^https?:/.test(v)) { m.url = v; delete m.command; } else { m.command = v; delete m.url; } } }),
      h('button', { onclick: () => { s.customMcp.splice(i, 1); draw(); } }, 'Remove'))),
      h('button', { onclick: () => { s.customMcp.push({ name: '', url: '' }); draw(); } }, '+ Add MCP server'));
    return h('div', {}, h('h3', {}, 'Game engine'), choices, e.note ? h('p', { class: 'muted small' }, e.note) : null,
      h('div', { class: 'row2', style: 'margin-top:14px' }, field('Engine version', ver), field('QA test command (agents run this before review)', test)), vlist,
      h('h3', {}, 'MCP servers for the agents'), mcps, custom,
      nav(() => { s.step = 2; draw(); }));
  }

  function docs() {
    const ref = h('textarea', { placeholder: 'Reference notes and links' });
    ref.value = s.reference;
    ref.oninput = () => { s.reference = ref.value; };
    const ta = h('textarea', { placeholder: 'Paste your game design document here (markdown or plain text), or load a file.' }); ta.value = s.gddText;
    ta.addEventListener('input', () => { s.gddText = ta.value; });
    const file = h('input', { type: 'file', accept: '.md,.txt,.markdown' });
    file.addEventListener('change', async () => { const f = file.files[0]; if (!f) return; if (f.size > 900_000) return toast('File too big (max 900 KB).', true); s.gddText = await f.text(); s.gddName = f.name; ta.value = s.gddText; toast(`Loaded ${f.name}`); });
    const prof = h('select', {}, cat.profiles.map((p) => h('option', { value: p, selected: p === s.profile }, p))); prof.addEventListener('change', () => { s.profile = prof.value; });
    return h('div', {}, h('h3', {}, 'Game design document'), h('p', { class: 'muted small' }, 'Saved as design/gdd/00-imported.md in the project. Update it anytime in Brief & references.'),
      field('Load a file', file), field('...or paste', ta),field('References', ref),field('Load reference file', upload(ref, (text) => { s.reference = text; })),
      field('Departments to staff', prof, 'lean = core team, standard = adds 3D, animation, audio, finance, full = every department. Change later.'),
      nav(() => { s.step = 3; draw(); }));
  }

  function review() {
    const e = eng();
    const mcp = [...e.mcps.filter((m) => s.mcp.has(m.id)).map((m) => ({ name: m.id, url: m.url, command: m.command, args: m.args })), ...s.customMcp.filter((m) => m.name && (m.url || m.command)).map((m) => ({ name: m.name, url: m.url, command: m.command }))];
    const rows = [['Name', `${s.name} (${s.id})`], ['Engine', `${e.label} ${s.version}`.trim()], ['MCP', mcp.map((m) => m.name).join(', ') || 'none'], ['QA command', s.test], ['Design doc', s.gddText ? `${s.gddName || 'pasted text'} (${num(s.gddText.length)} chars)` : 'none yet'], ['Team', s.profile]];
    const btn = h('button', { class: 'primary' }, 'Create project');
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Creating...';
      try {
        const r = await post('/studio-api/projects/create', { id: s.id, name: s.name.trim(), engine: s.engine, engineVersion: s.version, profile: s.profile, brief: s.brief, reference: s.reference, gddText: s.gddText, gddName: s.gddName, mcp, testCommand: s.test, ...(s.root !== 'projects' ? { root: s.root } : {}) });
        toast('Project created'); onCreated(r);
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Create project'; }
    });
    return h('div', {}, h('h3', {}, 'Review'), h('table', {}, h('tbody', {}, rows.map(([k, v]) => h('tr', {}, h('td', { class: 'muted' }, k), h('td', {}, v))))),
      h('p', { class: 'muted small' }, 'This creates the repo folder with CLAUDE.md, docs, design/, .mcp.json and codegraph.json, registers the project in Paperclip and creates its agents.'),
      h('div', { class: 'actions' }, h('button', { onclick: () => { s.step = 2; draw(); } }, 'Back'), btn));
  }
  draw();
}

// ================================================================ Usage & budget
export async function renderUsage(el, project) {
  clear(el).append(h('p', { class: 'muted' }, 'Loading...'));
  let u; try { u = await get('/studio-api/usage?project=' + encodeURIComponent(project)); } catch (e) { return clear(el).append(h('p', { class: 'muted' }, 'Could not load: ' + e.message)); }
  clear(el);
  const totalTokens = u.accounts.reduce((a, x) => a + x.tokens, 0);
  const spend = u.accounts.reduce((a, x) => a + x.costUsd, 0);
  el.append(h('div', { class: 'pagehead' }, h('div', {}, h('h2', {}, 'Usage & budget'), h('p', {}, 'Tokens, runs and money per account and per project, this month.'))));
  el.append(h('div', { class: 'kpis' },
    h('div', { class: 'kpi' }, h('small', {}, 'Spend (API keys)'), h('b', {}, usd(spend)), h('span', {}, u.company.budgetUsd ? `of ${usd(u.company.budgetUsd)} company budget` : 'no company budget set'), u.company.budgetUsd ? bar(Math.round((spend / u.company.budgetUsd) * 100)) : null),
    h('div', { class: 'kpi' }, h('small', {}, 'Tokens used'), h('b', {}, num(totalTokens)), h('span', {}, 'input + output, all accounts')),
    h('div', { class: 'kpi' }, h('small', {}, 'Subscription runs'), h('b', {}, String(u.accounts.reduce((a, x) => a + x.subRuns, 0))), h('span', {}, 'use plan quota, no per-token money')),
    h('div', { class: 'kpi' }, h('small', {}, 'API runs'), h('b', {}, String(u.accounts.reduce((a, x) => a + x.apiRuns, 0))), h('span', {}, 'billed per token'))));
  el.append(h('div', { class: 'panel' }, h('h3', {}, 'By account'), h('table', {}, h('thead', {}, h('tr', {}, ['Account', 'Type', 'Tokens in / out', 'Cost', 'Runs', 'Limit (you set)', ''].map((x) => h('th', {}, x)))),
    h('tbody', {}, u.accounts.map((a) => {
      const lim = a.limits ?? {};
      const limText = [lim.monthlyBudgetUsd ? usd(lim.monthlyBudgetUsd) + '/mo' : null, lim.monthlyTokens ? num(lim.monthlyTokens) + ' tokens/mo' : null, lim.runsPerDay ? lim.runsPerDay + ' runs/day' : null, lim.maxParallel ? lim.maxParallel + ' parallel' : null].filter(Boolean).join(', ');
      const pct = a.percentBudget ?? a.percentTokens;
      return h('tr', {}, h('td', {}, h('b', {}, a.id), h('div', { class: 'small muted' }, a.label)), h('td', {}, h('span', { class: 'tag' }, a.kind === 'api_key' ? 'API KEY' : 'ACCOUNT')),
        h('td', {}, `${num(a.tokensIn)} / ${num(a.tokensOut)}`), h('td', {}, a.kind === 'api_key' ? usd(a.costUsd) : 'plan quota'), h('td', {}, `${a.apiRuns + a.subRuns}`),
        h('td', {}, limText || h('span', { class: 'muted' }, 'none set'), pct != null ? bar(pct) : null),
        h('td', {}, h('button', { onclick: () => editLimits(a, () => renderUsage(el, project)) }, 'Set limits')));
    })))));
  el.append(h('div', { class: 'panel' }, h('h3', {}, 'By project'), h('table', {}, h('thead', {}, h('tr', {}, ['Project', 'Tokens', 'Cost (API)', 'Runs', 'Agents billed'].map((x) => h('th', {}, x)))),
    h('tbody', {}, u.projects.map((p) => h('tr', {}, h('td', {}, h('b', {}, p.name)), h('td', {}, num(p.tokens)), h('td', {}, usd(p.costUsd)), h('td', {}, String(p.apiRuns + p.subRuns)), h('td', {}, String(p.agents))))))));
  el.append(h('p', { class: 'muted small' }, u.note));
}

function editLimits(a, done) {
  const lim = a.limits ?? {};
  const mk = (label, key, ph) => { const i = h('input', { type: 'number', min: '0', value: lim[key] ?? '', placeholder: ph }); return { i, key, node: field(label, i) }; };
  const fs = [mk('Monthly budget (USD)', 'monthlyBudgetUsd', 'e.g. 50'), mk('Monthly tokens', 'monthlyTokens', 'e.g. 5000000'), mk('Runs per day', 'runsPerDay', 'e.g. 40'), mk('Max parallel sessions', 'maxParallel', 'e.g. 2')];
  const box = h('div', { class: 'panel', style: 'position:fixed;top:20%;left:50%;transform:translateX(-50%);z-index:80;width:380px;box-shadow:0 20px 60px #000' }, h('h3', {}, `Limits for ${a.id}`), ...fs.map((f) => f.node),
    h('p', { class: 'muted small' }, 'Soft limits shown on this page. A subscription\'s real quota is enforced by the provider.'),
    h('div', { class: 'actions' }, h('button', { onclick: () => box.remove() }, 'Cancel'), h('button', { class: 'primary', onclick: async () => {
      const limits = {}; for (const f of fs) if (f.i.value !== '' && Number(f.i.value) > 0) limits[f.key] = Number(f.i.value);
      try {
        const cur = (await get('/studio-api/accounts')).accounts.find((x) => x.id === a.id);
        const account = { models: cur.models, provider: cur.provider, kind: cur.kind, label: cur.label, ...(cur.kind === 'subscription' ? { home: cur.where } : {}), ...(cur.kind === 'api_key' ? { secretRef: cur.secretRef } : {}), ...(Object.keys(limits).length ? { limits } : {}) };
        await post('/studio-api/config', { edit: { op: 'account-upsert', id: a.id, account } }); toast('Limits saved'); box.remove(); done();
      } catch (e) { toast(e.message, true); }
    } }, 'Save')));
  document.body.append(box);
}

// ================================================================ Users & access
export async function renderUsers(el, me) {
  clear(el);
  el.append(h('div', { class: 'pagehead' }, h('div', {}, h('h2', {}, 'Users & access'), h('p', {}, 'Who can open this studio. Owners change things; viewers only look.'))));
  if (!me || me.role !== 'owner') return el.append(h('p', { class: 'muted' }, 'Only owners can manage users.'));
  let users = []; try { users = (await get('/studio-api/users')).users; } catch (e) { return el.append(h('p', { class: 'muted' }, e.message)); }
  const name = h('input', { placeholder: 'user name' }), pw = h('input', { type: 'password', placeholder: 'password (8+ characters, empty = user name only)', autocomplete: 'new-password' });
  const role = h('select', {}, h('option', { value: 'viewer' }, 'viewer (read only)'), h('option', { value: 'owner' }, 'owner (full control)'));
  el.append(h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, ['User', 'Role', 'Created', ''].map((x) => h('th', {}, x)))),
    h('tbody', {}, users.map((u) => h('tr', {}, h('td', {}, h('b', {}, u.name)), h('td', {}, h('span', { class: 'tag ' + (u.role === 'owner' ? 'warn' : '') }, u.role)), h('td', { class: 'muted' }, new Date(u.createdAt).toLocaleDateString()),
      h('td', {}, u.name === me.name ? h('span', { class: 'muted small' }, 'you') : h('button', { class: 'bad', onclick: async () => { if (!confirm(`Remove user ${u.name}?`)) return; try { await post('/studio-api/users', { remove: u.name }); renderUsers(el, me); } catch (e) { toast(e.message, true); } } }, 'Remove'))))))));
  el.append(h('div', { class: 'panel' }, h('h3', {}, 'Add user'), h('div', { class: 'row2' }, field('Name', name), field('Password', pw)), field('Role', role),
    h('button', { class: 'primary', onclick: async () => { try { await post('/studio-api/users', { name: name.value, password: pw.value, role: role.value }); toast('User added'); renderUsers(el, me); } catch (e) { toast(e.message, true); } } }, 'Add user')));
}
