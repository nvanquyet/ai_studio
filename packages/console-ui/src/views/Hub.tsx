import { useEffect, useState } from 'preact/hooks';
import { get, post, time } from '../api';
import type { AppInfo, GameRow, InputReport } from '../types';
import { Badge, Button, Card, Empty, Field, Notice, errText, toast } from '../ui';
import { DropZone, FsPicker } from '../pickers';
import { FlowMap, type StageId } from './FlowMap';
import { Header } from './parts';

interface Summary { state: string; phase: number; planned: number; merged: number; busy: string | null; last: string | null; autoPaused: string | null; setupDone: number; setupTotal: number; blockedBy: string | null }
type Game = GameRow & { flow: Summary };
interface Options { editors: { version: string; path: string }[]; packages: { id: string; label: string; on: boolean; note?: string }[]; mcp: { id: string; label: string; note: string }[] }

const stage = (f: Summary): StageId => f.blockedBy ? (/Unity/.test(f.blockedBy) ? 'unity' : /Brief|GDD/.test(f.blockedBy) ? 'input' : 'create')
  : f.state === 'not started' ? 'check' : f.planned === 0 ? 'plan' : f.state === 'finished' ? 'milestone' : 'work';
const stateTone = (s: string) => (s === 'running' ? 'ok' : s === 'auto-paused' ? 'bad' : s === 'finished' ? 'info' : s === 'paused' ? 'warn' : 'muted') as 'ok';

/** The hub (port 3200): every game of this PC with where its flow is, Create game, and the older projects. */
export function Hub({ info }: { info: AppInfo }) {
  const [games, setGames] = useState<Game[] | null>(null);
  const [legacy, setLegacy] = useState<{ id: string; name: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const load = () => get<{ games: Game[]; legacy: { id: string; name: string }[] }>('/games').then((r) => { setGames(r.games); setLegacy(r.legacy); }).catch((e) => toast(errText(e), true));
  useEffect(() => { void load(); const t = window.setInterval(load, 5000); return () => clearInterval(t); }, []);
  const open = async (g: Game) => {
    const r = await post<{ url: string; started: boolean }>(`/games/${g.id}/open`);
    if (r.started) toast(`Starting the console of ${g.name} on port ${g.port}…`);
    window.setTimeout(() => window.open(r.url, '_blank'), r.started ? 6000 : 0);
  };
  return (
    <div class="page">
      <Header me={info.me} title="Games" sub="One console per game: Open runs that game's own console on its own port. Several games can run side by side." />
      <main class="content narrow">
        {creating ? <CreateGame onCancel={() => setCreating(false)} onCreated={() => { setCreating(false); void load(); }} /> : <>
          <div class="row spread"><h2>Your games</h2><Button kind="primary" onClick={() => setCreating(true)}>+ Create game</Button></div>
          {!games ? <Empty>Loading…</Empty> : !games.length ? <Card><Empty>No game yet. Create one: it makes the ROOT folders, the Project repo and the game's own console.</Empty></Card> :
            games.map((g) => (
              <Card title={<span>{g.name} <span class="muted small mono">{g.id}</span></span>} actions={<>
                <Badge tone={stateTone(g.flow.state)}>{g.flow.state}{g.flow.phase ? ` · phase ${g.flow.phase}/5` : ''}</Badge>
                <Badge tone={g.open ? 'ok' : 'muted'}>console :{g.port} {g.open ? 'open' : 'closed'}</Badge>
                <Button kind={g.open ? undefined : 'primary'} onClick={() => open(g)}>{g.open ? 'Go to console' : 'Open console'}</Button></>}>
                <FlowMap at={stage(g.flow)} stop={g.flow.autoPaused ?? g.flow.blockedBy} compact />
                <div class="facts">
                  <span>Setup <b>{g.flow.setupDone}/{g.flow.setupTotal}</b></span><span>Cards <b>{g.flow.planned}</b></span><span>Merged <b>{g.flow.merged}</b></span>
                  <span>Unity <b>{g.unityVersion ?? '—'}</b></span>{g.flow.busy && <span>Working: <b>{g.flow.busy}</b></span>}
                </div>
                {g.flow.autoPaused && <Notice tone="bad">Auto-paused: {g.flow.autoPaused}</Notice>}
                {g.flow.blockedBy && !g.flow.autoPaused && <Notice tone="warn">Waiting for: {g.flow.blockedBy}</Notice>}
                {g.flow.last && <p class="small muted">Last: {time(g.flow.last.slice(0, 24))} {g.flow.last.slice(25)}</p>}
                <p class="small muted mono">{g.root}</p>
              </Card>))}
          <Card title="How a game runs"><FlowMap at="create" /><p class="small muted">Each stage writes a file to ROOT/Reports. Start stays locked until Check passes; a repeated error pauses the game and says why.</p></Card>
          {legacy.length > 0 && <Card title="Older projects" actions={<a class="btn btn-ghost" href="/studio/legacy/">Open previous console</a>}>
            <p class="muted small">{legacy.map((x) => x.name).join(', ')}: made before the studio layout; they run in the previous console, unchanged.</p></Card>}
        </>}
      </main>
    </div>
  );
}

function CreateGame(p: { onCancel: () => void; onCreated: () => void }) {
  const [opt, setOpt] = useState<Options | null>(null);
  const [f, setF] = useState({ root: '', name: '', id: '', version: '', base: 'develop', brief: '' });
  const [gdd, setGdd] = useState<{ path: string; name: string; text: string } | null>(null);
  const [imports, setImports] = useState<string[]>([]);
  const [pk, setPk] = useState<Set<string>>(new Set()); const [mcp, setMcp] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<'' | 'root' | 'gdd' | 'imports'>('');
  const [check, setCheck] = useState<InputReport | null>(null);
  const [result, setResult] = useState<{ steps: string[] } | null>(null);
  useEffect(() => { get<Options>('/layout/options').then((o) => { setOpt(o); setPk(new Set(o.packages.filter((x) => x.on).map((x) => x.id))); setF((v) => ({ ...v, version: o.editors[0]?.version ?? '' })); }).catch((e) => toast(errText(e), true)); }, []);
  useEffect(() => { const t = window.setTimeout(() => { if (f.brief || gdd) post<InputReport>('/layout/input-check', { brief: f.brief, gdd: gdd?.text ?? '' }).then(setCheck).catch(() => {}); }, 400); return () => clearTimeout(t); }, [f.brief, gdd]);
  const set = (k: keyof typeof f) => (e: Event) => setF({ ...f, [k]: (e.currentTarget as HTMLInputElement).value });
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 32).replace(/-+$/, '');
  const useGdd = async (file: string) => { try { const r = await post<{ name: string; text: string }>('/layout/gdd-text', { path: file }); setGdd({ path: file, ...r }); } catch (e) { toast(errText(e), true); } };
  const addImports = (files: string[]) => setImports((x) => [...new Set([...x, ...files])]);
  const create = async () => {
    try {
      const r = await post<{ steps: string[] }>('/layout/init', { root: f.root.trim(), name: f.name.trim(), id: f.id || slug(f.name), unityVersion: f.version, baseBranch: f.base,
        packages: [...pk], mcp: [...mcp], brief: f.brief || undefined, gddFile: gdd?.path, imports });
      setResult(r); toast('Game created');
    } catch (e) { toast(errText(e), true); }
  };
  if (!opt) return <Card title="Create game"><Empty>Loading…</Empty></Card>;
  if (result) return (
    <Card title="Game created" actions={<Button kind="primary" onClick={p.onCreated}>Back to games</Button>}>
      <pre class="log">{result.steps.join('\n')}</pre>
      <Notice>Next: Open console. Its Setup page makes the Unity project (headless, with your packages), checks the Brief and GDD, then Check and Start.</Notice>
    </Card>);
  return (
    <Card title="Create game" actions={<Button kind="ghost" onClick={p.onCancel}>Cancel</Button>}>
      <h4>1 · Where and what</h4>
      <Field label="ROOT folder" hint="Empty or new folder. The tool makes Project, Modeling, UI-UX, Screenshots, Reports and .studio inside it.">
        <div class="row"><input value={f.root} onInput={set('root')} placeholder="pick a folder" style={{ flex: 1, width: 'auto' }} /><Button onClick={() => setPicker('root')}>Browse…</Button></div>
      </Field>
      <div class="grid3">
        <Field label="Game name"><input value={f.name} onInput={set('name')} placeholder="Gem Dig 2" /></Field>
        <Field label="Id" hint={'default: ' + (slug(f.name) || '…')}><input value={f.id} onInput={set('id')} placeholder={slug(f.name)} /></Field>
        <Field label="Integration branch"><input value={f.base} onInput={set('base')} /></Field>
      </div>
      <h4>2 · Unity</h4>
      <Field label="Unity version" hint={opt.editors.length ? 'installed on this PC' : 'no editor found on this PC: install one with Unity Hub (the machine that runs the flow needs it)'}>
        <select value={f.version} onChange={set('version')}>{opt.editors.map((e) => <option value={e.version}>{e.version}</option>)}<option value="">other…</option></select>
        {!opt.editors.some((e) => e.version === f.version) && <input value={f.version} onInput={set('version')} placeholder="6000.3.23f1" />}
      </Field>
      <div class="grid2">
        <div><div class="field-label">Packages from Unity's registry</div>{opt.packages.map((x) => (
          <label class="check"><input type="checkbox" checked={pk.has(x.id)} onChange={(e) => { const n = new Set(pk); e.currentTarget.checked ? n.add(x.id) : n.delete(x.id); setPk(n); }} /><span>{x.label}{x.note && <small class="muted"> · {x.note}</small>}</span></label>))}</div>
        <div><div class="field-label">Your Unity packages (.unitypackage, .tgz) <Button kind="ghost" onClick={() => setPicker('imports')}>Browse…</Button></div>
          <DropZone exts={['.unitypackage', '.tgz']} multiple label="Drop Unity packages" onFiles={(x) => addImports(x.map((y) => y.path))} />
          <ul class="chips">{imports.map((x) => <li>{x.split(/[\\/]/).pop()} <button class="link" onClick={() => setImports(imports.filter((y) => y !== x))}>×</button></li>)}</ul>
          <small class="muted">Imported headless when the Unity project is made (Setup, step 2). You can add more later.</small></div>
      </div>
      <h4>3 · Master Prompt and GDD <span class="muted small">(optional now, required before Start)</span></h4>
      <div class="grid2">
        <Field label="Master Prompt" hint="What to build in this run: the game, platform, scope, out of scope, definition of done."><textarea rows={9} value={f.brief} onInput={set('brief')} /></Field>
        <div><div class="field-label">GDD file (PDF, Word .docx or Markdown) <Button kind="ghost" onClick={() => setPicker('gdd')}>Browse…</Button></div>
          <DropZone exts={['.pdf', '.docx', '.md', '.markdown', '.txt']} label="Drop the GDD" onFiles={(x) => x[0] && void useGdd(x[0].path)} />
          {gdd && <p class="small"><b>{gdd.name}</b> · {gdd.text.length.toLocaleString()} characters read <button class="link" onClick={() => setGdd(null)}>remove</button></p>}
          {gdd && <details><summary>Text read from the GDD</summary><pre class="log">{gdd.text.slice(0, 8000)}</pre></details>}</div>
      </div>
      {check && <><Notice tone={check.ok ? 'ok' : 'warn'}>{check.ok ? 'Brief and GDD have every required section.' : 'Missing sections (Start stays locked until they are there):'}</Notice><InputList report={check} /></>}
      <h4>4 · MCP (optional)</h4>
      {opt.mcp.map((x) => (
        <label class="check"><input type="checkbox" checked={mcp.has(x.id)} onChange={(e) => { const n = new Set(mcp); e.currentTarget.checked ? n.add(x.id) : n.delete(x.id); setMcp(n); }} /><span>{x.label}<small class="muted"> · {x.note}</small></span></label>))}
      <div class="row end"><Button kind="primary" onClick={create} disabled={!f.root.trim() || !f.name.trim() || !f.version}>Create game</Button></div>
      {picker === 'root' && <FsPicker mode="folder" title="Choose the ROOT folder" start={f.root} onPick={([x]) => setF({ ...f, root: x! })} onClose={() => setPicker('')} />}
      {picker === 'gdd' && <FsPicker mode="files" exts={['.pdf', '.docx', '.md', '.markdown', '.txt']} title="Choose the GDD" onPick={([x]) => void useGdd(x!)} onClose={() => setPicker('')} />}
      {picker === 'imports' && <FsPicker mode="files" multiple exts={['.unitypackage', '.tgz']} title="Choose Unity packages" onPick={addImports} onClose={() => setPicker('')} />}
    </Card>
  );
}

export function InputList({ report }: { report: InputReport }) {
  return <ul class="checklist">{report.items.map((i) => (
    <li class={i.ok ? 'ok' : i.level === 'error' ? 'bad' : 'warn'}><b>{i.ok ? '✓' : i.level === 'error' ? '✗' : '·'}</b> {i.doc === 'brief' ? 'Brief' : 'GDD'} · {i.title}{!i.ok && <span class="muted"> — {i.hint}</span>}</li>))}</ul>;
}
