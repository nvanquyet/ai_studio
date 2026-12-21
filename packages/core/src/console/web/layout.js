// Studio layout (Unity): the flow-v2 wizard and the per-project layout panel (Unity setup job, MCP, Check).
import { upload } from './workspace.js';
import { h, clear, get, post, toast } from './dom.js';

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const VER_RE = /^\d{4}\.\d+\.\d+[abfp]\d+$/;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 32).replace(/-+$/, '');
const field = (label, input, hint) => h('div', { class: 'field' }, h('label', {}, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
const bad = 'color:var(--bad, #c33)';
const good = 'color:var(--ok, #2a7)';

/** One game = one ROOT folder: ROOT/{Project, Modeling, UI-UX, Screenshots, Reports, .studio}. */
export async function renderLayoutWizard(el, { onCreated }) {
  clear(el).append(h('p', { class: 'muted' }, 'Loading...'));
  let opt;
  try { opt = await get('/studio-api/layout/options'); } catch (e) { return clear(el).append(h('p', { class: 'muted' }, 'Could not load: ' + e.message)); }
  const s = { step: 0, root: '', name: '', id: '', idTouched: false, version: opt.editors[0]?.version ?? '', base: 'develop',
    packages: new Set(opt.packages.filter((p) => p.on).map((p) => p.id)), mcp: new Set(['unity-mcp']), brief: '', gdd: '', reference: '', check: null };
  const STEPS = ['ROOT & name', 'Unity & tools', 'Brief & GDD', 'Review & create'];
  const wrap = h('div');
  el.innerHTML = ''; el.append(wrap);

  function draw() {
    clear(wrap);
    wrap.append(h('div', { class: 'steps' }, STEPS.map((t, i) => h('span', { class: i === s.step ? 'on' : '' }, `${i + 1}. ${t}`))));
    wrap.append(h('div', { class: 'panel' }, [basics, unity, input, review][s.step]()));
  }
  const nav = (next, ok = true, label = 'Next') => h('div', { class: 'actions' },
    s.step > 0 ? h('button', { onclick: () => { s.step--; draw(); } }, 'Back') : null,
    h('button', { class: 'primary', disabled: !ok, onclick: next }, label));

  function basics() {
    const root = h('input', { value: s.root, placeholder: 'e.g. D:\\Games\\GemDig2  (empty or new folder; the tool creates the tree)' });
    root.addEventListener('input', () => { s.root = root.value.trim(); });
    const name = h('input', { value: s.name, placeholder: 'e.g. Gem Dig 2' });
    const id = h('input', { value: s.id, placeholder: 'gem-dig-2' });
    name.addEventListener('input', () => { s.name = name.value; if (!s.idTouched) { s.id = slug(s.name); id.value = s.id; } });
    id.addEventListener('input', () => { s.idTouched = true; s.id = id.value; });
    const base = h('input', { value: s.base }); base.addEventListener('input', () => { s.base = base.value.trim(); });
    return h('div', {}, h('h3', {}, 'Where the game lives'),
      h('p', { class: 'muted small' }, 'ROOT holds everything of this game. The studio adds only missing folders and files: running it again on the same ROOT is safe.'),
      field('ROOT folder (absolute path)', root), h('div', { class: 'row2' }, field('Game name', name), field('Project id', id, 'a-z, 0-9, dash; 2-32 chars')),
      field('Integration branch', base, 'Agents merge here. The studio never pushes unless flow.push is set.'),
      nav(() => {
        if (!/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(s.root)) return toast('ROOT must be an absolute path.', true);
        if (!s.name.trim() || !ID_RE.test(s.id)) return toast('Give a name and a valid id.', true);
        s.step = 1; draw();
      }));
  }

  function unity() {
    const ver = h('input', { value: s.version, list: 'unity-vers', placeholder: '6000.0.40f1' }); ver.addEventListener('input', () => { s.version = ver.value.trim(); });
    const vlist = h('datalist', { id: 'unity-vers' }, opt.editors.map((e) => h('option', { value: e.version })));
    const eds = opt.editors.length ? h('p', { class: 'small muted' }, 'Installed: ' + opt.editors.map((e) => e.version).join(', '))
      : h('p', { class: 'small', style: bad }, 'No Unity editor found on this PC. Install one with Unity Hub (or set UNITY_EDITOR) before step 2.');
    const pk = opt.packages.map((p) => h('label', { style: 'display:flex;gap:8px;margin:4px 0' },
      h('input', { type: 'checkbox', checked: s.packages.has(p.id), onchange: (ev) => { ev.target.checked ? s.packages.add(p.id) : s.packages.delete(p.id); } }),
      h('span', {}, h('b', {}, p.label), ' ', h('code', { class: 'small' }, p.id), p.note ? h('div', { class: 'small muted' }, p.note) : null)));
    const mc = opt.mcp.map((m) => h('label', { style: 'display:flex;gap:8px;margin:4px 0' },
      h('input', { type: 'checkbox', checked: s.mcp.has(m.id), onchange: (ev) => { ev.target.checked ? s.mcp.add(m.id) : s.mcp.delete(m.id); } }),
      h('span', {}, h('b', {}, m.label), m.note ? h('div', { class: 'small muted' }, m.note) : null)));
    return h('div', {}, h('h3', {}, 'Unity'), field('Unity version', ver, 'The real editor creates the project in step 2 (no hand-made Unity folders).'), vlist, eds,
      h('h3', {}, 'Packages installed in step 2'), pk, h('h3', {}, 'MCP servers (.mcp.json)'), mc,
      nav(() => { if (!VER_RE.test(s.version)) return toast('Unity version looks like 6000.0.40f1', true); s.step = 2; draw(); }));
  }

  let timer = null;
  function input() {
    const report = h('div', { class: 'small' });
    const show = () => {
      clear(report);
      if (!s.check) return report.append(h('p', { class: 'muted' }, 'Section check appears here.'));
      report.append(h('p', {}, h('b', { style: s.check.ok ? good : bad }, s.check.ok ? 'Input complete' : 'Missing required sections'),
        ' (the flow refuses to start on missing required sections; a TODO counts as missing).'));
      report.append(h('ul', {}, s.check.items.map((i) => h('li', { style: i.ok ? good : i.level === 'error' ? bad : '' },
        (i.ok ? 'OK ' : i.level === 'error' ? 'MISSING ' : 'optional ') + (i.doc === 'brief' ? 'Brief: ' : 'GDD: ') + i.title + (i.ok ? '' : ' - ' + i.hint)))));
    };
    const recheck = () => { clearTimeout(timer); timer = setTimeout(async () => { try { s.check = await post('/studio-api/layout/input-check', { brief: s.brief, gdd: s.gdd }); show(); } catch { /* ignore */ } }, 400); };
    const brief = h('textarea', { rows: 10, placeholder: '# Master Brief\n## Game\n## Platform\n## Scope of this run\n## Out of scope\n## Definition of done' }); brief.value = s.brief;
    brief.addEventListener('input', () => { s.brief = brief.value; recheck(); });
    const gdd = h('textarea', { rows: 14, placeholder: '# GDD\n## Core loop\n## Rules and numbers\n## Win / lose\n## Controls\n## Screens\n## Content\n## Acceptance criteria\n## Milestones' }); gdd.value = s.gdd;
    gdd.addEventListener('input', () => { s.gdd = gdd.value; recheck(); });
    const ref = h('textarea', { rows: 4, placeholder: 'References: links, games to compare, art direction notes' }); ref.value = s.reference;
    ref.addEventListener('input', () => { s.reference = ref.value; });
    show(); recheck();
    return h('div', {}, h('h3', {}, 'Master Brief and GDD'),
      h('p', { class: 'muted small' }, 'Written to Project/design/MASTER_BRIEF.md and design/gdd/GDD.md. Leave empty to fill the templates there later; Start stays blocked until they are complete.'),
      field('Master Brief', brief), field('Upload brief', upload(brief, (t) => { s.brief = t; recheck(); })),
      field('Game design document', gdd), field('Upload GDD', upload(gdd, (t) => { s.gdd = t; recheck(); })),
      field('References', ref), report, nav(() => { s.step = 3; draw(); }));
  }

  function review() {
    const R = s.root.replace(/[\\/]+$/, '');
    const unityDir = 'UNITY_PROJECT_' + s.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const tree = [R, '|-- Project/            git repo (' + s.base + ')', '|   |-- .claude/  skills/  docs/  design/  tools/',
      '|   `-- ' + unityDir + '/   (step 2: created by Unity ' + s.version + ')', '|-- Modeling/  References/  3D/{Blender,Export,Previews}  Animation/{...}',
      '|-- UI-UX/  Demo UI/  Details/', '|-- Screenshots/  playthrough/  tasks/', '|-- Reports/  CHANGES.md  history.jsonl  checks/ setup/ cto/ ...', '`-- .studio/  layout.json  _flows/' + s.id + '/  worktrees/'].join('\n');
    const out = h('div');
    const btn = h('button', { class: 'primary' }, 'Create layout');
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Creating...';
      try {
        const r = await post('/studio-api/layout/init', { root: R, name: s.name.trim(), id: s.id, unityVersion: s.version, baseBranch: s.base,
          packages: [...s.packages], mcp: [...s.mcp], brief: s.brief || undefined, gdd: s.gdd || undefined, reference: s.reference || undefined });
        clear(out).append(h('h3', {}, 'Created'), h('pre', { class: 'small' }, r.steps.join('\n')),
          h('p', {}, 'Next on the project page: 2. Create Unity project, 3. Start MCP, 4. Check, 5. Start.'));
        toast('Layout created'); onCreated(r);
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Create layout'; }
    });
    return h('div', {}, h('h3', {}, 'Review'), h('pre', { class: 'small' }, tree),
      h('table', {}, h('tbody', {}, opt.guide.map((g) => h('tr', {}, h('td', {}, h('code', {}, g.path)), h('td', { class: 'muted small' }, g.owner), h('td', { class: 'small' }, g.purpose))))),
      h('p', { class: 'muted small' }, 'Packages: ' + [...s.packages].join(', ') + '. MCP: ' + ([...s.mcp].join(', ') || 'none') + '. Input: ' + (s.check?.ok ? 'complete' : 'incomplete (fill design/ before Start)') + '.'),
      h('div', { class: 'actions' }, h('button', { onclick: () => { s.step = 2; draw(); } }, 'Back'), btn), out);
  }
  draw();
}

/** Layout panel on a project page: Unity setup job, MCP status/start, preflight Check. */
export function layoutPanel(project, layout) {
  const box = h('div', { class: 'panel' });
  const log = h('pre', { class: 'small', style: 'max-height:260px;overflow:auto', hidden: true });
  const checks = h('div');
  const mcp = h('div', { class: 'small' });
  const loadMcp = async () => {
    try { const r = await get(`/studio-api/projects/${project}/mcp`); clear(mcp).append(...(r.servers.length ? r.servers.map((m) => h('div', { style: m.ok ? good : bad }, `${m.ok ? 'OK' : 'DOWN'} ${m.name} (${m.kind}) ${m.detail}`)) : [h('span', { class: 'muted' }, 'no MCP servers')])); }
    catch (e) { clear(mcp).append(e.message); }
  };
  const unityBtn = h('button', {}, 'Create / update Unity project');
  unityBtn.addEventListener('click', async () => {
    unityBtn.disabled = true; log.hidden = false; log.textContent = 'Starting Unity (batch mode, takes minutes)...';
    try {
      const { job } = await post(`/studio-api/projects/${project}/unity`, {});
      const poll = async () => {
        const j = await get('/studio-api/jobs/' + job);
        log.textContent = j.lines.join('\n') + (j.done ? `\n\n${j.ok ? 'DONE' : 'FAILED'}${j.report ? ' - report ' + j.report : ''}` : '\n...');
        log.scrollTop = log.scrollHeight;
        if (!j.done) setTimeout(poll, 2000); else { unityBtn.disabled = false; toast(j.ok ? 'Unity project ready' : 'Unity setup failed', !j.ok); }
      };
      poll();
    } catch (e) { toast(e.message, true); unityBtn.disabled = false; }
  });
  const mcpBtn = h('button', {}, 'Start MCP');
  mcpBtn.addEventListener('click', async () => { try { const r = await post(`/studio-api/projects/${project}/mcp/start`, {}); toast(r.lines.join(' / ') || 'nothing to start'); setTimeout(loadMcp, 3000); } catch (e) { toast(e.message, true); } });
  const checkBtn = h('button', { class: 'primary' }, 'Check');
  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true;
    try { renderChecks(checks, await post('/studio-api/flow/check', { project })); } catch (e) { toast(e.message, true); }
    checkBtn.disabled = false;
  });
  box.append(h('h3', {}, 'Studio layout'), h('p', { class: 'small muted' }, 'ROOT ', h('code', {}, layout.root), layout.unity ? [' · Unity ', h('code', {}, layout.unity)] : ' · Unity project not created yet'),
    h('div', { class: 'actions', style: 'justify-content:flex-start' }, unityBtn, mcpBtn, checkBtn), log, h('h4', {}, 'MCP'), mcp, checks);
  loadMcp();
  return box;
}

export function renderChecks(el, r) {
  clear(el).append(h('h4', { style: r.ok ? good : bad }, r.ok ? 'READY to Start' : `${r.errors.length} blocking problem(s)`, ` · ${r.warnings.length} warning(s)`),
    h('table', {}, h('tbody', {}, r.checks.map((c) => h('tr', {},
      h('td', { style: c.ok ? good : c.level === 'error' ? bad : '' }, c.ok ? 'OK' : c.level === 'error' ? 'FAIL' : 'WARN'),
      h('td', { class: 'small muted' }, c.group), h('td', { class: 'small' }, c.label), h('td', { class: 'small' }, c.detail, !c.ok && c.fix ? h('div', { class: 'muted' }, 'Fix: ' + c.fix) : null))))),
    r.report ? h('p', { class: 'small muted' }, 'Saved: ' + r.report) : null);
}
