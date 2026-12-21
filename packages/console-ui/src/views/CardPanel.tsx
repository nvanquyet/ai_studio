import { useState } from 'preact/hooks';
import { post, time } from '../api';
import type { Flow, Node } from '../types';
import { Badge, Button, Card, Notice, errText, statusTone, toast } from '../ui';

const DONE = (n?: Node) => n?.status === 'merged';
/** Why a card is not moving, in words. */
export function waitReason(n: Node, all: Node[]): string | null {
  if (n.status === 'merged') return null;
  if (n.work?.held) return 'held by you';
  if (n.work?.parked) return 'parked: ' + n.work.parked;
  const open = n.after.filter((a) => !DONE(all.find((x) => x.id === a)));
  if (open.length) return 'waits for ' + open.join(', ');
  if (n.gate) return 'needs your decision (' + n.gate + ')';
  if (n.work?.retryAt && n.work.retryAt > Date.now()) return 'retry at ' + time(new Date(n.work.retryAt).toISOString());
  if (!n.identifier) return 'ready: issued when its phase opens';
  return null;
}

/**
 * One card in full: what it waits for and what waits for it (with what is handed over), how its work is going,
 * and the controls: hold / release, take out of park, send an instruction through the CTO.
 */
export function CardPanel({ n, flow, project, onClose, onPick }: { n: Node; flow: Flow; project: string; onClose: () => void; onPick: (id: string) => void }) {
  const [text, setText] = useState('');
  const all = flow.nodes; const w = n.work;
  const before = n.after.map((a) => all.find((x) => x.id === a)).filter(Boolean) as Node[];
  const after = all.filter((x) => x.after.includes(n.id));
  const act = async (what: string, extra: Record<string, unknown> = {}) => {
    if (!n.identifier) return;
    try { await post('/flow/card', { project, identifier: n.identifier, do: what, ...extra }); toast(what === 'note' ? 'Sent to the CTO: it re-plans this card on its next turn' : 'Done'); setText(''); } catch (e) { toast(errText(e), true); }
  };
  const why = waitReason(n, all);
  return (
    <Card title={<span><span class="mono">{n.identifier ?? n.id}</span> {n.title}</span>} actions={<>{n.issue && <a class="btn" href={'#/tasks/' + n.issue}>Card, diff & review</a>}<button class="link" onClick={onClose}>Close</button></>}>
      <div class="facts"><Badge tone={statusTone(n.status)}>{n.status.replace('_', ' ')}</Badge><span>{n.department}</span><span>phase {n.phase}</span>{n.priority && <span>priority {n.priority}</span>}
        {n.review?.length ? <span>reviewed by {n.review.join(', ')}</span> : null}{n.gate && <Badge tone="warn">{n.gate} gate</Badge>}</div>
      {why && <Notice tone={/held|parked|decision/.test(why) ? 'warn' : 'info'}>{why}</Notice>}
      <div class="grid2">
        <div><h4>Waits for</h4>{!before.length ? <p class="muted small">nothing: can start as soon as it is issued</p> :
          <ul class="deps">{before.map((d) => <li><a onClick={() => onPick(d.id)}><span class="mono">{d.identifier ?? d.id}</span> {d.title}</a> <Badge tone={statusTone(d.status)}>{DONE(d) ? 'merged: its files are in the base branch' : d.status}</Badge></li>)}</ul>}</div>
        <div><h4>Then unblocks</h4>{!after.length ? <p class="muted small">nothing waits for this card</p> :
          <ul class="deps">{after.map((d) => <li><a onClick={() => onPick(d.id)}><span class="mono">{d.identifier ?? d.id}</span> {d.title}</a> <span class="muted small">{d.department}</span></li>)}</ul>}</div>
      </div>
      <p class="small muted">Hand-over: a card starts from the integration branch after everything it waits for is merged there, so it gets their code, assets and docs. Nothing is passed by hand.</p>
      <h4>Work</h4>
      {!w ? <p class="muted small">Not issued yet: the CTO issues it when its phase is open and what it waits for is merged.</p> : <>
        <div class="facts">
          <span>Agent <b>{w.worker ?? '—'}</b></span><span>Account <b>{w.account ?? '—'}</b></span><span>Runs <b>{w.runs}</b></span><span>Retries <b>{w.retries}</b></span><span>Review FAILs <b>{w.reviewFails}/2</b></span>
          <span>Files <b>{w.files}</b></span>{w.branch && <span class="mono small">{w.branch}</span>}{w.lastRun && <span>last run {time(w.lastRun)}</span>}
        </div>
        {w.checks && <div class="facts"><span>QA: <b>{w.checks.test ?? '—'}</b></span><span>Review: <b>{w.checks.review ?? '—'}</b></span><span>CTO: <b>{w.checks.cto ?? '—'}</b></span></div>}
        {w.direction && <Notice>CTO direction: {w.direction}</Notice>}
        {w.error && <pre class="log">{w.error}</pre>}
      </>}
      <details><summary>Brief of this card</summary><p class="pre small">{n.body}</p></details>
      {n.identifier && n.status !== 'merged' && <>
        <h4>Steer</h4>
        <div class="row">
          {w?.held ? <Button kind="primary" onClick={() => act('release')}>Release</Button> : <Button onClick={() => act('hold')} title="No new run for this card until you release it">Hold this card</Button>}
          {w?.parked && <Button kind="primary" onClick={() => act('unpark')} title="Give it runs again (counters reset)">Take out of park</Button>}
        </div>
        <div class="row"><textarea rows={2} value={text} onInput={(e) => setText(e.currentTarget.value)} placeholder="Instruction for this card (changed requirement, a hint, what to fix)…" style={{ flex: 1 }} />
          <Button kind="primary" disabled={!text.trim()} onClick={() => act('note', { text })}>Send via CTO</Button></div>
        <p class="small muted">The CTO turns it into a direction for this card (spend and publish words are filtered). Sending also takes parked cards out of park.</p>
      </>}
    </Card>
  );
}
