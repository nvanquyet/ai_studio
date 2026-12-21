import { useEffect, useState } from 'preact/hooks';
import { get, time } from '../api';
import type { AppInfo, GraphNode, Snapshot } from '../types';
import { Badge, Card, Empty, Notice, cx, errText, statusTone } from '../ui';
import { CardPanel } from './CardPanel';

interface History {
  agent: { id: string; role: string; department: string; status: string };
  now: { identifier: string; title: string; status: string; since?: string }[];
  history: { at: string; identifier?: string; title?: string; status: string; error?: string }[];
  next: { id: string; title: string; ready: boolean; waitingFor: string[] }[];
}

/** Every department and its agents: what each is doing now, its last runs, and what it does next (and what that waits for). */
export function Agents({ info, snap }: { info: AppInfo; snap: Snapshot | null }) {
  const [agent, setAgent] = useState<string | null>(null);
  const [card, setCard] = useState<string | null>(null);
  const flow = snap?.flow;
  const g = (snap?.nodes as GraphNode[] | undefined) ?? [];
  const depts = g.filter((n) => n.kind === 'department');
  const agents = g.filter((n) => n.kind === 'agent');
  if (!flow) return <Empty>Loading…</Empty>;
  const picked = flow.nodes.find((n) => n.id === card || n.identifier === card);
  return (
    <div class="stack">
      <div class="page-head"><h2>Agents</h2><p class="muted">One room per department. Pick an agent for its current work, its run history and its next cards.</p></div>
      {picked && <CardPanel n={picked} flow={flow} project={info.game!.id} onClose={() => setCard(null)} onPick={setCard} />}
      {!depts.length ? <Card><Empty>No agents yet: Start creates them for the active roles.</Empty></Card> :
        <div class="depts">{depts.map((d) => {
          const mine = agents.filter((a) => a.department === d.department);
          const cards = flow.nodes.filter((n) => n.department === d.department);
          const merged = cards.filter((n) => n.status === 'merged').length;
          return (
            <Card title={<span>{d.label} <span class="muted small">{d.sub}</span></span>} actions={<Badge tone={statusTone(d.status)}>{d.status}</Badge>}>
              <div class="facts"><span>Cards <b>{cards.length}</b></span><span>Merged <b>{merged}</b></span><span>Open <b>{cards.length - merged}</b></span></div>
              {mine.map((a) => (
                <button class={cx('agent-row', agent === a.ref && 'on')} onClick={() => setAgent(agent === a.ref ? null : a.ref!)}>
                  <span><b>{a.label}</b> <span class="muted small">{a.account}</span></span><Badge tone={statusTone(a.status)}>{a.status}</Badge>
                </button>))}
              {agent && mine.some((a) => a.ref === agent) && <AgentHistory project={info.game!.id} id={agent} openCard={setCard} />}
            </Card>);
        })}</div>}
    </div>
  );
}

function AgentHistory({ project, id, openCard }: { project: string; id: string; openCard: (id: string) => void }) {
  const [h, setH] = useState<History | null>(null); const [err, setErr] = useState('');
  useEffect(() => {
    const load = () => get<History>(`/agent-history?project=${project}&agent=${id}`).then(setH).catch((e) => setErr(errText(e)));
    void load(); const t = window.setInterval(load, 15000); return () => clearInterval(t);
  }, [id]);
  if (err) return <Notice tone="bad">{err}</Notice>;
  if (!h) return <Empty>Loading…</Empty>;
  return (
    <div class="subcard">
      <h4>Now</h4>
      {!h.now.length ? <p class="muted small">idle</p> : <ul class="deps">{h.now.map((x) => <li><a onClick={() => openCard(x.identifier)}><span class="mono">{x.identifier}</span> {x.title}</a> <Badge tone={statusTone(x.status)}>{x.status}</Badge> <span class="muted small">{time(x.since)}</span></li>)}</ul>}
      <h4>Next for this department</h4>
      {!h.next.length ? <p class="muted small">nothing planned yet</p> : <ul class="deps">{h.next.map((x) => <li><a onClick={() => openCard(x.id)}><span class="mono">{x.id}</span> {x.title}</a> {x.ready ? <Badge tone="ok">ready</Badge> : <span class="muted small">waits for {x.waitingFor.join(', ')}</span>}</li>)}</ul>}
      <h4>Last runs</h4>
      {!h.history.length ? <p class="muted small">no run yet</p> :
        <table class="table small"><tbody>{h.history.map((r) => (
          <tr><td class="nowrap">{time(r.at)}</td><td>{r.identifier ? <a onClick={() => openCard(r.identifier!)}>{r.identifier}</a> : '—'} <span class="muted">{r.title}</span></td>
            <td><Badge tone={statusTone(r.status)}>{r.status}</Badge>{r.error && <div class="small warn-text">{r.error}</div>}</td></tr>))}</tbody></table>}
    </div>
  );
}
