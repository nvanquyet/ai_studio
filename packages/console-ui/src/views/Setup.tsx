import { useEffect, useRef, useState } from 'preact/hooks';
import { get, post } from '../api';
import type { AppInfo, CheckReport, Flow, InputReport, Job, McpState, Setup as SetupData } from '../types';
import { Badge, Button, Card, Empty, Notice, errText, toast } from '../ui';
import { InputList } from './Hub';
import { DropZone, FsPicker } from '../pickers';

const STEP_LABEL = ['1', '2', '3', '4', '5'];

/** The five setup steps in order; each shows its state and the one action that moves it forward. Start lives at the end. */
export function Setup({ info, flow }: { info: AppInfo; flow: Flow | null }) {
  const id = info.game!.id;
  const [data, setData] = useState<SetupData | null>(null);
  const [checks, setChecks] = useState<CheckReport | null>(null);
  const load = () => get<SetupData>('/game/setup').then(setData).catch((e) => toast(errText(e), true));
  useEffect(() => { void load(); }, []);
  if (!data) return <Empty>Loading…</Empty>;
  const step = (sid: string) => data.steps.find((s) => s.id === sid)!;
  const tone = (s: string) => (s === 'done' ? 'ok' : s === 'warn' ? 'warn' : 'muted') as 'ok' | 'warn' | 'muted';
  const head = (i: number, sid: string) => { const s = step(sid); return <span class="step-title"><span class={'num num-' + s.status}>{s.status === 'done' ? '✓' : STEP_LABEL[i]}</span>{s.title} <Badge tone={tone(s.status)}>{s.status === 'done' ? 'done' : s.status === 'warn' ? 'check' : 'to do'}</Badge></span>; };
  const runCheck = async () => { try { setChecks(await post<CheckReport>('/flow/check', { project: id })); void load(); } catch (e) { toast(errText(e), true); } };
  const start = async () => { try { await post('/flow/start', { project: id }); toast('Started: the CTO plans phase 1'); location.hash = '#/production'; } catch (e) { toast(errText(e), true); } };
  return (
    <div class="stack">
      <div class="page-head"><h2>Setup</h2><p class="muted">Do the steps in order. Start stays locked until Check has no blocking problem.</p></div>
      <Card title={head(0, 'layout')}>
        <p class="small muted">{step('layout').detail}</p>
        <details><summary>Folders of this game</summary>
          <table class="table small"><tbody>{data.guide.map((g) => <tr><td class="mono">{g.path}</td><td class="muted">{g.owner}</td><td>{g.purpose}</td></tr>)}</tbody></table>
        </details>
      </Card>
      <UnityStep id={id} title={head(1, 'unity')} detail={step('unity').detail} done={step('unity').status === 'done'} onDone={load} running={!!flow?.running} imports={data.imports ?? []} />
      <McpStep id={id} title={head(2, 'mcp')} />
      <InputStep id={id} title={head(3, 'input')} initial={data.brief} onSaved={load} running={!!flow?.running} />
      <Card title={head(4, 'check')} actions={<>
        <Button onClick={runCheck}>Run check</Button>
        {flow?.running ? <Badge tone="ok">running</Badge> : <Button kind="primary" disabled={!checks?.ok} title={checks?.ok ? '' : 'Run check first; fix every FAIL'} onClick={start}>Start production</Button>}
      </>}>
        {checks ? <CheckTable r={checks} /> : <p class="small muted">{step('check').detail}. Check runs everything Start needs: paths, git, Unity editor and project, input sections, CLI and sign-in of every active role, MCP, Paperclip.</p>}
      </Card>
    </div>
  );
}

function UnityStep(p: { id: string; title: preact.ComponentChildren; detail: string; done: boolean; running: boolean; onDone: () => void; imports: string[] }) {
  const [job, setJob] = useState<Job | null>(null);
  const [picking, setPicking] = useState(false);
  const add = async (files: string[]) => { try { await post('/game/imports', { files }); toast(`${files.length} package(s) added: press ${p.done ? 'Update' : 'Create'} Unity project to import them`); p.onDone(); } catch (e) { toast(errText(e), true); } };
  const logRef = useRef<HTMLPreElement>(null);
  const run = async () => {
    try {
      const { job: jid } = await post<{ job: string }>(`/projects/${p.id}/unity`);
      const poll = async () => {
        const j = await get<Job>('/jobs/' + jid); setJob(j);
        logRef.current?.scrollTo(0, logRef.current.scrollHeight);
        if (!j.done) window.setTimeout(poll, 2000); else { toast(j.ok ? 'Unity project ready' : 'Unity setup failed: see the log', !j.ok); p.onDone(); }
      };
      void poll();
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <Card title={p.title} actions={<Button kind={p.done ? undefined : 'primary'} disabled={p.running || (!!job && !job.done)} onClick={run}>{p.done ? 'Update Unity project' : 'Create Unity project'}</Button>}>
      <p class="small muted">{p.detail}. The Unity editor itself creates the project in batch mode, installs the packages, the studio tools and the test assemblies, runs the tests and commits. Takes a few minutes.</p>
      <div class="grid2">
        <div><div class="field-label">Your Unity packages ({p.imports.length}) <Button kind="ghost" onClick={() => setPicking(true)}>Browse…</Button></div>
          {p.imports.length ? <ul class="chips">{p.imports.map((x) => <li>{x}</li>)}</ul> : <p class="small muted">none yet</p>}</div>
        <DropZone exts={['.unitypackage', '.tgz']} multiple label="Drop .unitypackage / .tgz to add" onFiles={(x) => void add(x.map((y) => y.path))} />
      </div>
      <p class="small muted">Unity runs headless (no window) for the whole flow; screenshots and builds come from batch mode. Open the project in the Editor yourself whenever you want: the studio never opens it.</p>
      {picking && <FsPicker mode="files" multiple exts={['.unitypackage', '.tgz']} title="Choose Unity packages" onPick={(x) => void add(x)} onClose={() => setPicking(false)} />}
      {job && <pre class="log" ref={logRef}>{job.lines.join('\n') || 'starting Unity…'}{job.done ? `\n\n${job.ok ? 'DONE' : 'FAILED'}${job.report ? ' · report ' + job.report : ''}` : ''}</pre>}
    </Card>
  );
}

function McpStep(p: { id: string; title: preact.ComponentChildren }) {
  const [list, setList] = useState<McpState[] | null>(null);
  const load = () => get<{ servers: McpState[] }>(`/projects/${p.id}/mcp`).then((r) => setList(r.servers)).catch(() => setList([]));
  useEffect(() => { void load(); }, []);
  const start = async () => { const r = await post<{ lines: string[] }>(`/projects/${p.id}/mcp/start`).catch((e) => { toast(errText(e), true); return null; }); if (r) { toast(r.lines.join(' · ') || 'nothing to start'); window.setTimeout(load, 4000); } };
  return (
    <Card title={p.title} actions={<><Button onClick={load}>Refresh</Button><Button onClick={start}>Start MCP</Button></>}>
      {!list ? <Empty>Loading…</Empty> : !list.length ? <Empty>No MCP server configured (.mcp.json).</Empty> : (
        <table class="table small"><tbody>{list.map((m) => <tr><td><b>{m.name}</b></td><td>{m.kind}</td><td><Badge tone={m.ok ? 'ok' : 'warn'}>{m.ok ? 'up' : 'down'}</Badge></td><td class="muted">{m.detail}</td></tr>)}</tbody></table>)}
      <p class="small muted">UnityMCP needs the Unity editor open with the MCP for Unity package. stdio servers (blender) are started by the agent's CLI when it needs them.</p>
    </Card>
  );
}

function InputStep(p: { id: string; title: preact.ComponentChildren; initial: { brief: string; gdd: string; reference: string }; onSaved: () => void; running: boolean }) {
  const [v, setV] = useState(p.initial);
  const [report, setReport] = useState<InputReport | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => post<InputReport>('/layout/input-check', { brief: v.brief, gdd: v.gdd }).then(setReport).catch(() => {}), 400); return () => clearTimeout(t); }, [v.brief, v.gdd]);
  const set = (k: keyof typeof v) => (e: Event) => { setV({ ...v, [k]: (e.currentTarget as HTMLTextAreaElement).value }); setDirty(true); };
  const [picking, setPicking] = useState(false); const [gddName, setGddName] = useState('');
  const useGdd = async (path: string) => { try { const r = await post<{ name: string; text: string }>('/layout/gdd-text', { path }); setV((x) => ({ ...x, gdd: r.text })); setGddName(r.name); setDirty(true); } catch (e) { toast(errText(e), true); } };
  const save = async () => { try { await post('/flow/brief', { project: p.id, ...v }); setDirty(false); toast(p.running ? 'Saved: the CTO re-plans with it' : 'Saved'); p.onSaved(); } catch (e) { toast(errText(e), true); } };
  return (
    <Card title={p.title} actions={<Button kind={dirty ? 'primary' : undefined} disabled={!dirty} onClick={save}>Save</Button>}>
      <div class="grid2">
        <label class="field"><span class="field-label">Master Prompt</span><textarea rows={14} value={v.brief} onInput={set('brief')} placeholder="## Game · ## Platform · ## Scope of this run · ## Out of scope · ## Definition of done" /></label>
        <div class="field"><span class="field-label">GDD file (PDF, Word .docx, Markdown) <Button kind="ghost" onClick={() => setPicking(true)}>Browse…</Button></span>
          <DropZone exts={['.pdf', '.docx', '.md', '.markdown', '.txt']} label={gddName ? 'Replace ' + gddName : 'Drop the GDD'} onFiles={(x) => x[0] && void useGdd(x[0].path)} />
          <details open={!!v.gdd && !gddName}><summary>GDD text the agents read ({v.gdd.length.toLocaleString()} characters)</summary><textarea rows={10} value={v.gdd} onInput={set('gdd')} /></details></div>
      </div>
      {picking && <FsPicker mode="files" exts={['.pdf', '.docx', '.md', '.markdown', '.txt']} title="Choose the GDD" onPick={([x]) => void useGdd(x!)} onClose={() => setPicking(false)} />}
      <label class="field"><span class="field-label">References</span><textarea rows={3} value={v.reference} onInput={set('reference')} /></label>
      {report && (report.ok ? <Notice tone="ok">All required sections are present.</Notice> : <Notice tone="warn">Missing sections block Start (a TODO counts as missing).</Notice>)}
      {report && <InputList report={report} />}
    </Card>
  );
}

export function CheckTable({ r }: { r: CheckReport }) {
  return (
    <div>
      {r.ok ? <Notice tone="ok">READY: Start is unlocked. {r.warnings.length} warning(s).</Notice> : <Notice tone="bad">{r.errors.length} blocking problem(s). Fix each FAIL, then run the check again.</Notice>}
      <table class="table small">
        <thead><tr><th /><th>Group</th><th>Check</th><th>Detail / fix</th></tr></thead>
        <tbody>{[...r.checks].sort((a, b) => Number(a.ok) - Number(b.ok)).map((c) => (
          <tr class={c.ok ? '' : c.level === 'error' ? 'row-bad' : 'row-warn'}>
            <td><Badge tone={c.ok ? 'ok' : c.level === 'error' ? 'bad' : 'warn'}>{c.ok ? 'OK' : c.level === 'error' ? 'FAIL' : 'WARN'}</Badge></td>
            <td class="muted">{c.group}</td><td>{c.label}</td>
            <td>{c.detail}{!c.ok && c.fix && <div class="fix">→ {c.fix}</div>}</td>
          </tr>))}</tbody>
      </table>
      {r.report && <p class="small muted">Saved to {r.report}</p>}
    </div>
  );
}
