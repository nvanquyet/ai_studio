// Accounts & API keys. One card per account: sign in, paste the key, edit, rename, delete. Below: which account each project uses.
import { h, clear, get, post, toast } from './dom.js';

const STATE_TAG = { logged_in: 'ok', api_key: 'ok', not_logged_in: 'bad', no_login: 'mut', unknown: 'mut' };
const PROVIDERS = { antigravity: 'Antigravity', claude: 'Claude', openai: 'Codex / OpenAI', google: 'Gemini', nous: 'Hermes', local: 'Local tools' };
const providerLabel = (p) => PROVIDERS[p] || p;
let view = null, projectId = null, root = null, adding = false, editing = null, requestId = 0;

export async function renderAccounts(el, refresh = false, selected = projectId) {
  projectId = selected;
  root = el;
  {
    const seq = ++requestId;
    if (el.querySelector('.routing button.primary:enabled') && refresh && !confirm('Discard pending route edits and refresh the model lists?')) return;
    clear(el).append(h('p', { class: 'muted', role: 'status' }, 'Checking available models for each account…'));
    try {
      const result = await get('/studio-api/accounts' + (refresh ? '?refresh=1' : ''));
      if (seq !== requestId) return;
      view = result;
    } catch (e) { if (seq === requestId) clear(el).append(h('p', { class: 'muted' }, 'Could not load accounts: ' + e.message)); return; }
  }
  if (!projectId || !view.projects.some((p) => p.id === projectId)) projectId = view.projects[0]?.id ?? null;
  draw();
}

async function edit(e, okText) {
  try { await post('/studio-api/config', { edit: e }); toast(okText || 'Saved'); view = await get('/studio-api/accounts'); editing = null; adding = false; draw(); return true; }
  catch (err) { toast(err.message, true); return false; }
}
const reload = () => renderAccounts(root, true);

function draw() {
  clear(root);
  root.append(...[
    h('div', { class: 'acchead' }, h('h2', {}, 'Accounts & API keys', h('small', {}, 'every login or key the agents can use')),
      h('button', { class: 'primary', onclick: () => { adding = !adding; draw(); } }, adding ? 'Close' : '+ Add account'), h('button', { onclick: reload }, 'Refresh logins & models')),
    adding ? addPanel() : null,
    projectPanel(), h('div', { class: 'acgrid' }, view.accounts.map(card)),
  ].filter(Boolean));
}

function card(a) {
  const type = a.kind === 'api_key' ? 'API KEY' : a.kind === 'none' ? 'CLI SESSION' : 'ACCOUNT';
  const c = h('div', { class: 'acard' });
  c.append(h('div', { class: 'achead' }, h('b', {}, a.id), h('span', { class: 'tag' }, providerLabel(a.provider)), h('span', { class: 'tag mut' }, type)),
    h('div', { class: 'muted small' }, a.label),
    h('div', {}, h('span', { class: 'tag ' + (STATE_TAG[a.state.kind] || 'mut') }, a.state.text)));
  if (a.catalog) {
    const { source, checkedAt, models } = a.catalog;
    const info = { cli: 'CLI model list', cache: 'Saved list · live check failed', configured: 'Configured only · API access unverified',
      'signed-out': 'Sign in to check access', unavailable: 'Model list unavailable · refresh to retry' };
    c.append(h('details', {}, h('summary', { class: 'small' }, models.length + ' models · ' + info[source]),
      checkedAt && h('div', { class: 'small muted' }, new Date(checkedAt).toLocaleString()),
      models.map((m) => h('p', { class: 'small' }, h('code', {}, m.id), ' · ', m.efforts.join(' / ') || 'Auto'))));
  }
  // --- 1. sign in
  if (a.loginCommand) c.append(h('div', { class: 'loginbar' },
    h('button', { class: a.state.kind === 'logged_in' ? '' : 'primary', title: 'Opens a sign-in window for this account', onclick: () => startLogin(a) }, a.state.kind === 'logged_in' ? 'Switch account' : 'Log in'),
    h('button', { onclick: reload, title: 'Check the login state again' }, 'Re-check')));
  // --- 2. API key field
  if (a.kind === 'api_key') {
    const input = h('input', { type: 'password', placeholder: a.state.kind === 'api_key' ? 'paste a new key to replace the saved one' : 'paste the API key here', autocomplete: 'off', class: 'keyfield' });
    c.append(h('div', { class: 'loginbar' }, input, h('button', { class: 'primary', onclick: async () => {
      try { await post('/studio-api/secrets', { name: a.secretRef, value: input.value }); input.value = ''; toast('Key saved, encrypted in Paperclip. It is never shown again.'); reload(); } catch (e) { toast(e.message, true); }
    } }, 'Save key')), h('div', { class: 'muted small' }, `stored as secret ${a.secretRef}`));
  }
  c.append(h('div', { class: 'small' }, a.usedBy.length ? ['Used by ', a.usedBy.map((u) => `${u.project} (${u.departments.length} depts)`).join(', ')] : h('span', { class: 'muted' }, 'Not used by any project yet')));
  // --- 3. edit / rename / delete
  if (editing === a.id) c.append(editForm(a));
  else c.append(h('div', { class: 'loginbar' },
    h('button', { onclick: () => { editing = a.id; draw(); } }, 'Edit'),
    h('button', { onclick: () => { const n = prompt(`New name for ${a.id} (lowercase letters, digits, dashes):`, a.id); if (n && n !== a.id) edit({ op: 'account-rename', id: a.id, to: n }, `Renamed to ${n}`); } }, 'Rename'),
    h('button', { class: 'bad', disabled: a.usedBy.length > 0 || a.defaultFor.length > 0, title: a.usedBy.length || a.defaultFor.length ? 'In use: switch its projects/departments to another account first' : 'Delete this account', onclick: () => confirm(`Delete account ${a.id}?${a.kind === 'api_key' ? '\n(The stored key stays in Paperclip secrets; delete it there if you want.)' : ''}`) && edit({ op: 'account-remove', id: a.id }, 'Account deleted') }, 'Delete')));
  return c;
}

async function startLogin(a) {
  try { const r = await post('/studio-api/accounts/login', { id: a.id }); toast(r.note); [8000, 20000, 40000].forEach((ms) => setTimeout(() => { if (root?.isConnected) reload(); }, ms)); }
  catch (e) { toast(e.message, true); }
}

function editForm(a) {
  const label = h('input', { value: a.label, style: 'width:100%' });
  const secret = a.kind === 'api_key' ? h('input', { value: a.secretRef ?? '', style: 'width:100%' }) : null;
  return h('div', { class: 'editbox' }, h('label', { class: 'small' }, 'Description'), label, secret ? h('label', { class: 'small' }, 'Secret name (where the key is stored)') : null, secret,
    h('div', { class: 'loginbar' }, h('button', { class: 'primary', onclick: () => {
      const account = { provider: a.provider, kind: a.kind, label: label.value || a.id };
      if (a.kind === 'subscription') account.home = a.where;
      if (a.kind === 'api_key') account.secretRef = secret.value;
      if (a.models.length) account.models = a.models;
      if (a.limits) account.limits = a.limits;
      edit({ op: 'account-upsert', id: a.id, account }, 'Saved');
    } }, 'Save'), h('button', { onclick: () => { editing = null; draw(); } }, 'Cancel')));
}

function addPanel() {
  const prov = h('select', {}, Object.keys(view.models).filter((p) => p !== 'antigravity').map((p) => h('option', { value: p }, providerLabel(p))));
  const mode = h('select', {}, h('option', { value: 'account' }, 'Account: sign in with a login'), h('option', { value: 'apikey' }, 'API key'));
  const session = { value: 'new' };
  const id = h('input', { placeholder: 'e.g. claude-work', style: 'width:100%' });
  const label = h('input', { placeholder: 'optional: whose account is it?', style: 'width:100%' });
  const hint = h('div', { class: 'muted small' });
  const sessionRow = [];
  const sync = () => {
    const isKey = mode.value === 'apikey';
    for (const el of sessionRow) el.style.display = isKey ? 'none' : '';
    hint.textContent = isKey ? 'You paste the key on the card that appears (stored encrypted in Paperclip, never in files).'
      : 'A sign-in window opens right after you create it; the session is saved in this tool\'s own data folder, separate from every other account.';
  };
  mode.addEventListener('change', sync); prov.addEventListener('change', sync); sync();
  return h('div', { class: 'addpanel' }, h('h3', {}, 'New account'),
    h('div', { class: 'form' }, h('label', {}, 'Provider'), prov, h('label', {}, 'Type'), mode, ...sessionRow, h('label', {}, 'Name'), id, h('label', {}, 'Description'), label, h('div', { class: 'full' }, hint),
      h('div', { class: 'full' }, h('button', { class: 'primary', onclick: async () => {
        const name = id.value.trim();
        const isKey = mode.value === 'apikey';
        const account = { provider: prov.value, kind: isKey ? 'api_key' : 'subscription', label: label.value || `${providerLabel(prov.value)} ${name}` };
        if (isKey) account.secretRef = `${name.toUpperCase().replace(/-/g, '_')}_KEY`;
        else account.home = `${view.homeBase}\\${name}`;
        const fresh = !isKey && session.value === 'new';
        if (await edit({ op: 'account-upsert', id: name, account }, `Account ${name} created`) && fresh) { view = await get('/studio-api/accounts?refresh=1'); draw(); await startLogin({ id: name }); }
      } }, 'Create'))));
}


function select(title, options, value) {
  const el = h('select', { 'aria-label': title, title });
  const fill = (values, current) => {
    clear(el);
    for (const opt of values) {
      const [id, text] = Array.isArray(opt) ? opt : [opt, opt];
      el.append(h('option', { value: id },text));
    }
    if ([...el.options].some((o) => o.value === current)) el.value = current;
    el.disabled = !el.options.length;
  };
  fill(options,value);
  el.refill = fill;
  return el;
}
function projectPanel() {
  const project = view.projects.find((p) => p.id === projectId);
  if (!project) return h('p', {}, 'Create a project to configure a team.');
  const rows = new Map();
  const choices = (a) => a.catalog?.models ?? (a.models.length ? a.models : view.models[a.provider] ?? [])
    .map((id) => ({ id, label:id, efforts: view.efforts[a.provider] ?? [] }));
  const usable = view.accounts.filter((a) => choices(a).length && a.state.kind !== 'not_logged_in');
  const save = h('button', { class: 'primary', disabled: true, onclick: async () => {
    const routes = Object.fromEntries([...rows].filter(([,v]) => v.changed).map(([key, v]) => [key, v.read()]));
    if (Object.values(routes).some((t) => !t.account || !t.model || t.fallback && !t.fallback.model)) return toast('Choose an available model for every edited route.', true);
    save.disabled = true;
    save.textContent = 'Applying…';
    if (!await edit({ op: 'project-routes', project: project.id, routes }, 'Applied to ' + project.name + ' · active on the next run')) {
      save.textContent = 'Retry apply'; save.disabled = false;
    }
  } }, 'Save & apply');
  const controls = project.rows.map((r) => {
    const allowed = usable.filter((a) => !['cto','cross-review'].includes(r.department) || a.kind !== 'api_key');
    const ids = allowed.map((a) => a.id);
    const title = r.departmentName + ' · ';
    const acc = select(title + 'Account',ids,r.account);
    const model = select(title + 'Model',[],r.model);
    const effort = select(title + 'Effort',[],r.effort);
    const fallback = select(title + 'Fallback',[],r.fallback?.account);
    const backup = select(title + 'Fallback model',[],r.fallback?.model);
    const tier = select(title + 'Fallback effort',[],r.fallback?.effort);
    const mode = select(title + 'Activation',[['active','Active'],['deferred','Deferred'],['phase','Phase-gated']],r.mode);
    const phase = select(title + 'From phase',[1,2,3,4,5].map((n) => [String(n),'Phase ' + n]),String(r.fromPhase));
    const adapter = h('small', {});
    const changed = () => { rows.get(r.department).changed = true; save.disabled = false; };
    const missing = (el, value) => {
      if (!value || [...el.options].some((o) => o.value === value)) return;
      el.append(h('option', { value:'', disabled:true }, value + ' · unavailable'));
      el.selectedIndex = el.options.length - 1;
    };
    missing(acc,r.account);
    const fill = (id, m, e, wanted) => {
      const a = allowed.find((x) => x.id === id.value);
      const items = a ? choices(a) : [];
      const selected = items.find((x) => x.id === wanted?.model || x.aliases?.includes(wanted?.model));
      m.refill(items.map((x) => [x.id, x.label === x.id ? x.id : x.id + ' · ' + x.label]), selected?.id);
      if (wanted && id.value === wanted.account && !selected) missing(m,wanted.model);
      const effortOptions = (desired) => {
        const levels = items.find((x) => x.id === m.value)?.efforts ?? [];
        e.refill(levels.length ? [['','Auto'],...levels] : [['','Auto']],desired);
        e.disabled = !levels.length;
      };
      effortOptions(selected && a.id === wanted?.account ? wanted.effort ?? '' : 'medium');
      m.onchange = () => effortOptions(e.value);
    };
    const syncBackup = () => {
      fill(fallback,backup,tier,r.fallback);
      backup.hidden = tier.hidden = !fallback.value;
    };
    const sync = (event) => {
      fill(acc,model,effort,r);
      const a = allowed.find((v) => v.id === acc.value);
      adapter.textContent = (({ claude:'claude_local', openai:'codex_local', antigravity:'antigravity' })[a?.provider] ?? 'Check login') +
        (a?.catalog && a.catalog.source !== 'cli' ? ' · ' + a.catalog.source : '');
      const wanted = event ? fallback.value : r.fallback?.account;
      fallback.refill([['','No fallback'],...ids.filter((x) => x !== acc.value)],wanted);
      if (!event && wanted && wanted !== acc.value) missing(fallback,wanted);
      syncBackup();
    };
    const syncMode = () => { phase.hidden = mode.value !== 'phase'; };
    sync(); syncMode();
    mode.onchange = syncMode; acc.onchange = sync; fallback.onchange = syncBackup;
    const target = (a,m,e) => ({ account: a.value, model: m.value, ...(e.value ? { effort:e.value } : {}) });
    rows.set(r.department, { account: acc, model, changed: false, read: () => ({
      ...target(acc,model,effort), fallback: fallback.value ? target(fallback,backup,tier) : null,
      mode: mode.value, fromPhase: Number(phase.value),
    }) });
    return h('tr', { onchange: changed }, h('td', {}, h('b', {}, r.departmentName),adapter), h('td', {},acc),
      h('td', {}, model, effort), h('td', {}, fallback,backup,tier), h('td', {},mode,phase));
  });
  const provider = select('Switch provider',[...new Set(usable.map((a) => a.provider))].map((p) => [p,providerLabel(p)]));
  const account = select('Replacement account',[]);
  const refill = () => account.refill(usable.filter((a) => a.provider === provider.value).map((a) => a.id));
  provider.onchange = refill; refill();
  const change = h('button', { onclick: () => {
    for (const row of rows.values()) {
      if (usable.find((a) => a.id === row.account.value)?.provider !== provider.value || ![...row.account.options].some((o) => o.value === account.value)) continue;
      const current = row.model.value;
      row.account.value = account.value;
      row.account.dispatchEvent(new Event('change', { bubbles: true }));
      if ([...row.model.options].some((x) => x.value === current)) {
        row.model.value = current;
        row.model.dispatchEvent(new Event('change', { bubbles:true }));
      }
    }
  } }, 'Switch provider accounts');
  return h('section', { class: 'routing' },
    h('div', { class:'spread sticky' },h('div', {}, h('b', {}, project.name), h('small', {}, 'Apply to future runs. In-flight work keeps its current session.')), save),
    h('div', { class: 'gatebar' },provider,'→',account,change),
    h('div',{ class: 'routeTable' },h('table', {},h('thead', {},h('tr', {},['Department','Account','Model & effort','Fallback','Activation'].map((s) => h('th', {},s)))),h('tbody', {},controls))));
}
