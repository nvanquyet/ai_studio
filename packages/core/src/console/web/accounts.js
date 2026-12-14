// Accounts & API keys. One card per account: sign in, paste the key, edit, rename, delete. Below: which account each project uses.
import { h, clear, get, post, toast } from './dom.js';

const STATE_TAG = { logged_in: 'ok', api_key: 'ok', not_logged_in: 'bad', no_login: 'mut', unknown: 'mut' };
const PROVIDERS = { claude: 'Claude', openai: 'Codex / OpenAI', google: 'Gemini', nous: 'Hermes', local: 'Local tools' };
const providerLabel = (p) => PROVIDERS[p] || p;
let view = null, projectId = null, dirty = new Set(), root = null, adding = false, editing = null;

export async function renderAccounts(el, refresh = false) {
  root = el;
  if (!view || refresh) {
    try { view = await get('/studio-api/accounts' + (refresh ? '?refresh=1' : '')); } catch (e) { clear(el).append(h('p', { class: 'muted' }, 'Could not load accounts: ' + e.message)); return; }
  }
  if (!projectId || !view.projects.some((p) => p.id === projectId)) projectId = view.projects[0]?.id ?? null;
  draw();
}

async function edit(e, okText) {
  try { await post('/studio-api/config', { edit: e }); dirty.add(projectId); toast(okText || 'Saved'); view = await get('/studio-api/accounts'); editing = null; adding = false; draw(); return true; }
  catch (err) { toast(err.message, true); return false; }
}
const reload = () => renderAccounts(root, true);

function draw() {
  clear(root);
  root.append(...[
    h('div', { class: 'acchead' }, h('h2', {}, 'Accounts & API keys', h('small', {}, 'every login or key the agents can use')),
      h('button', { class: 'primary', onclick: () => { adding = !adding; draw(); } }, adding ? 'Close' : '+ Add account'), h('button', { onclick: reload }, 'Re-check logins')),
    adding ? addPanel() : null,
    h('div', { class: 'acgrid' }, view.accounts.map(card)),
    h('details', { open: true }, h('summary', {}, 'Which account does each project use'), projectPanel()),
    h('details', {}, h('summary', {}, 'Company default account per department'), defaultsTable()),
  ].filter(Boolean));
}

function card(a) {
  const type = a.kind === 'api_key' ? 'API KEY' : a.kind === 'none' ? 'NO LOGIN' : 'ACCOUNT';
  const c = h('div', { class: 'acard' });
  c.append(h('div', { class: 'achead' }, h('b', {}, a.id), h('span', { class: 'tag' }, providerLabel(a.provider)), h('span', { class: 'tag mut' }, type)),
    h('div', { class: 'muted small' }, a.label),
    h('div', {}, h('span', { class: 'tag ' + (STATE_TAG[a.state.kind] || 'mut') }, a.state.text)));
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
      edit({ op: 'account-upsert', id: a.id, account }, 'Saved');
    } }, 'Save'), h('button', { onclick: () => { editing = null; draw(); } }, 'Cancel')));
}

function addPanel() {
  const prov = h('select', {}, Object.keys(view.models).map((p) => h('option', { value: p }, providerLabel(p))));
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

// ---------------------------------------------------------------- which account each project / department uses
function defaultsTable() {
  const rows = view.departments.map((d) => h('tr', {}, h('td', {}, d.name), h('td', {}, h('span', { class: 'tag' }, providerLabel(d.provider || 'local'))),
    h('td', {}, accountSelect(d.provider, d.account, (v) => edit({ op: 'department-account', department: d.id, account: v }, `Default for ${d.name} is now ${v}`), false))));
  return h('table', {}, h('thead', {}, h('tr', {}, ['Department', 'Provider', 'Default account'].map((x) => h('th', {}, x)))), h('tbody', {}, rows));
}

function accountSelect(provider, current, onChange, withDefault, defaultText = '(department default)') {
  const sel = h('select', {});
  if (withDefault) sel.append(h('option', { value: '' }, defaultText));
  for (const a of view.accounts.filter((x) => !provider || x.provider === provider)) sel.append(h('option', { value: a.id }, `${a.id}${a.kind === 'api_key' ? ' (API key)' : ''}`));
  sel.value = current ?? '';
  sel.addEventListener('change', () => onChange(sel.value || null));
  return sel;
}

function projectPanel() {
  const proj = view.projects.find((p) => p.id === projectId);
  const pick = h('select', {}, view.projects.map((p) => h('option', { value: p.id }, `${p.name} (${p.id})`)));
  pick.value = projectId ?? ''; pick.addEventListener('change', () => { projectId = pick.value; draw(); });
  if (!proj) return h('p', { class: 'muted' }, 'No projects configured.');
  const deptProvider = new Map(view.departments.map((d) => [d.id, d.provider]));
  const out = h('div', {}, h('div', { class: 'gatebar' }, 'Project:', pick,
    h('button', { class: dirty.has(proj.id) ? 'primary' : '', onclick: apply, title: 'Push the accounts to this project\'s agents' }, dirty.has(proj.id) ? 'Apply changes to agents' : 'Apply to agents')));
  const rows = proj.rows.map((r) => h('tr', {},
    h('td', {}, r.departmentName), h('td', { class: 'small' }, `${r.adapter}${r.model ? ' / ' + r.model : ''}`),
    h('td', {}, accountSelect(deptProvider.get(r.department), r.account, (v) => edit({ op: 'project-account', project: proj.id, key: r.department, account: v }, v ? `${r.departmentName} now uses ${v}` : 'Override removed'), false)),
    h('td', {}, h('span', { class: 'tag ' + (r.source === 'default' ? 'mut' : 'warn') }, r.source === 'default' ? 'company default' : 'chosen for this project'))));
  out.append(h('table', {}, h('thead', {}, h('tr', {}, ['Department', 'Adapter / model', 'Account', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rows)));

  const keyKind = h('select', {}, h('option', { value: 'provider' }, 'every department of a provider'), h('option', { value: 'model' }, 'one model only (e.g. an API key for Opus)'));
  const prov = h('select', {}, Object.keys(view.models).map((p) => h('option', { value: p }, providerLabel(p))));
  const model = h('select', {}); const acc = h('select', {});
  const refill = () => {
    clear(model).append(...(view.models[prov.value] || []).map((m) => h('option', { value: m }, m))); model.disabled = keyKind.value !== 'model';
    clear(acc).append(...view.accounts.filter((a) => a.provider === prov.value).map((a) => h('option', { value: a.id }, `${a.id}${a.kind === 'api_key' ? ' (API key)' : ''}`)));
  };
  keyKind.addEventListener('change', refill); prov.addEventListener('change', refill); refill();
  const existing = proj.overrides.length ? h('table', {}, h('tbody', {}, proj.overrides.map((o) => h('tr', {}, h('td', {}, h('code', {}, o.key)), h('td', {}, o.account), h('td', {}, h('button', { onclick: () => edit({ op: 'project-account', project: proj.id, key: o.key, account: null }, 'Override removed') }, 'Remove')))))) : null;
  out.append(h('h3', {}, 'Switch a whole provider or one model for this project'), existing,
    h('div', { class: 'gatebar' }, keyKind, prov, model, '→', acc, h('button', { class: 'primary', onclick: () => edit({ op: 'project-account', project: proj.id, key: keyKind.value === 'model' ? `${prov.value}:${model.value}` : prov.value, account: acc.value }, 'Saved') }, 'Use it')));
  return out;
}

async function apply() {
  try { toast('Applying to agents...'); const r = await post('/studio-api/apply', { project: projectId }); dirty.delete(projectId); toast(r.summary); draw(); }
  catch (e) { toast(e.message, true); }
}
