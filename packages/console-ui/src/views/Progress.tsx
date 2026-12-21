import { useEffect, useState } from 'preact/hooks';
import { get, time } from '../api';
import type { AppInfo, Snapshot } from '../types';
import { Badge, Card, Empty, Meter, Notice, cx, statusTone } from '../ui';

interface FTask { id: string; title: string; status: string; department: string; startAt: string; endAt: string; critical: boolean }
interface Forecast { etaAt: string; totalHours: number; criticalPath: string[]; warnings: string[]; burn: { done: number; total: number; percent: number }; open: number; done: number; tasks: FTask[]; velocity: ({ department: string } & Record<string, { hours: number; samples: number; source: string }>)[] }
const STATES = ['planned', 'todo', 'in_progress', 'in_review', 'merged', 'blocked', 'parked'] as const;

/** Detailed progress: phases, every department's cards by state, the forecast (ETA, critical path, timeline), speed and token use. */
export function Progress({ info, snap }: { info: AppInfo; snap: Snapshot | null }) {
  const [f, setF] = useState<Forecast | null>(null); const [ferr, setFerr] = useState('');
  useEffect(() => {
    const load = () => get<Forecast>('/forecast?project=' + info.game!.id).then(setF).catch((e) => setFerr(String(e.message ?? e)));
    void load(); const t = window.setInterval(load, 30000); return () => clearInterval(t);
  }, []);
  const flow = snap?.flow; if (!flow) return <Empty>Loading…</Empty>;
  const depts = [...new Set(flow.nodes.map((n) => n.department))].sort();
  const count = (d: string, s: string) => flow.nodes.filter((n) => n.department === d && (n.status === s || (s === 'todo' && !(STATES as readonly string[]).includes(n.status)))).length;
  const usage = snap?.usage?.accounts ?? []; const maxTok = Math.max(1, ...usage.map((u) => u.tokens));
  const span = f?.tasks.length ? [Math.min(...f.tasks.map((t) => +new Date(t.startAt))), Math.max(...f.tasks.map((t) => +new Date(t.endAt)))] as const : null;
  const pos = (a: string) => (span ? ((+new Date(a) - span[0]) / (span[1] - span[0] || 1)) * 100 : 0);
  return (
    <div class="stack">
      <div class="page-head"><h2>Progress</h2><p class="muted">Live. Hours per card are learned from this studio's finished cards (3+ of a size per department); before that, defaults.</p></div>
      <div class="meters">
        <Meter label="Overall" value={flow.overall} note={`phase ${flow.phase}/5`} />
        <Meter label="Work done (weighted by size)" value={f?.burn.percent ?? null} note={f ? `${f.done} done · ${f.open} open` : ''} />
        <div class="meter"><div class="small muted">Estimated finish</div><b>{f?.open ? time(f.etaAt) : f ? 'nothing open' : '…'}</b><small class="muted">{f ? `${Math.round(f.totalHours)} work hours left` : ''}</small></div>
        <div class="meter"><div class="small muted">Blocked / parked</div><b>{flow.nodes.filter((n) => n.status === 'blocked').length} / {flow.parked.length}</b><small class="muted">{flow.autoPaused ? 'auto-paused' : flow.running ? 'running' : 'paused'}</small></div>
      </div>
      <Card title="Phases">{flow.phases.map((p) => (
        <div class={cx('phase-row', p.phase === flow.phase && 'on')}><span>Phase {p.phase}</span><div class="bar"><i style={{ width: `${p.percent}%` }} /></div><span class="small">{p.done}/{p.total} · {p.percent}%</span></div>))}</Card>
      <Card title="Departments">
        {!depts.length ? <Empty>No cards yet.</Empty> :
          <table class="table small"><thead><tr><th>Department</th>{STATES.map((s) => <th>{s.replace('_', ' ')}</th>)}<th>Done</th></tr></thead>
            <tbody>{depts.map((d) => { const all = flow.nodes.filter((n) => n.department === d).length; const m = count(d, 'merged'); return (
              <tr><td><b>{d}</b></td>{STATES.map((s) => { const c = count(d, s); return <td>{c ? <Badge tone={statusTone(s)}>{c}</Badge> : <span class="muted">·</span>}</td>; })}
                <td><div class="bar small-bar"><i style={{ width: `${(m / all) * 100}%` }} /></div></td></tr>); })}</tbody></table>}
      </Card>
      <Card title="Timeline (forecast)">
        {ferr ? <Notice tone="warn">{ferr}</Notice> : !f ? <Empty>Loading…</Empty> : !f.tasks.length || !span ? <Empty>No open work to forecast.</Empty> : <>
          {f.warnings.map((w) => <Notice tone="warn">{w}</Notice>)}
          <div class="gantt">{f.tasks.map((t) => (
            <div class="gantt-row" title={`${t.title}\n${time(t.startAt)} → ${time(t.endAt)}`}><span class="small ellipsis">{t.critical ? '★ ' : ''}{t.title}</span>
              <div class="gantt-track"><i class={cx(t.critical && 'crit', 'st-' + t.status)} style={{ left: `${pos(t.startAt)}%`, width: `${Math.max(pos(t.endAt) - pos(t.startAt), 0.8)}%` }} /></div><span class="small muted">{t.department}</span></div>))}</div>
          <p class="small muted">★ critical path: a delay there moves the finish date.</p></>}
      </Card>
      {f && f.velocity.length > 0 && <Card title="Speed per department (learned)">
        <table class="table small"><thead><tr><th>Department</th>{['S', 'M', 'L'].map((s) => <th>{s}</th>)}</tr></thead>
          <tbody>{f.velocity.map((v) => <tr><td>{v.department}</td>{['S', 'M', 'L'].map((s) => { const x = v[s]; return <td>{x ? <>{x.hours.toFixed(1)} h <span class="muted">({x.source === 'history' ? x.samples + ' cards' : 'default'})</span></> : '—'}</td>; })}</tr>)}</tbody></table></Card>}
      <Card title="Tokens and quota this month">
        {!usage.length ? <Empty>No runs counted yet.</Empty> : usage.map((u) => { const q = snap?.balances?.[u.id] ?? []; return (
          <div class="usage-row"><span><b>{u.id}</b> <span class="muted small">{u.kind}</span></span>
            <div class="bar"><i style={{ width: `${(u.tokens / maxTok) * 100}%` }} /></div>
            <span class="small">{u.tokens.toLocaleString()} tok{u.costUsd ? ` · $${u.costUsd.toFixed(2)}` : ''}{q.map((w) => ` · ${w.name} ${w.remaining}% left`).join('')}</span></div>); })}
      </Card>
    </div>
  );
}
