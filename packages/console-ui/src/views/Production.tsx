import { useEffect, useRef, useState } from 'preact/hooks';
import { post, time } from '../api';
import type { AppInfo, Flow, Node } from '../types';
import { Badge, Button, Card, Empty, Meter, Notice, errText, statusTone, toast } from '../ui';

/** The run: state, phase progress, what the CTO planned, the conversation with the CTO, and what blocks the flow. */
export function Production({ info, flow }: { info: AppInfo; flow: Flow | null }) {
  const id = info.game!.id;
  if (!flow) return <Empty>Loading…</Empty>;
  const act = async (a: string, body: Record<string, unknown> = {}) => { try { await post('/flow/' + a, { project: id, ...body }); return true; } catch (e) { toast(errText(e), true); return false; } };
  const phase = flow.phases.find((p) => p.phase === flow.phase);
  return (
    <div class="stack">
      <div class="page-head row spread">
        <div><h2>Production</h2><p class="muted">{flow.finished ? 'Definition of done reached.' : flow.running ? (flow.busy ? flow.busy + ' is working.' : 'Running: the dispatcher checks every few seconds.') : flow.ready ? 'Paused. Start runs Check first.' : 'Waiting for the Brief and GDD (Setup).'}</p></div>
        <div class="row">
          {flow.running ? <Button kind="danger" onClick={() => act('pause').then((ok) => ok && toast('Paused'))}>Pause</Button>
            : <Button kind="primary" disabled={!flow.ready || flow.readOnly} onClick={() => act('start').then((ok) => ok && toast('Started'))}>Start</Button>}
        </div>
      </div>
      {flow.autoPaused && <Notice tone="bad"><b>Auto-paused by the loop breaker.</b> {flow.autoPaused}<div class="small">Fix the cause, run Check (Setup), then Start.</div></Notice>}
      {flow.gate && <Notice tone="warn"><b>Your decision:</b> {flow.gate.title} <Button onClick={() => confirm('Authorize: ' + flow.gate!.title + '?') && act('grant', { key: flow.gate!.key })}>Authorize</Button></Notice>}
      {flow.error && <Notice tone="warn">{flow.error}</Notice>}
      {Object.keys(flow.down).length > 0 && <Notice tone="warn"><b>Accounts out:</b> {Object.entries(flow.down).map(([a, w]) => `${a} (${w})`).join(' · ')}</Notice>}
      {flow.parked.length > 0 && <Notice tone="bad"><b>Parked cards</b> (no more runs until you send the CTO a message):{flow.parked.map((x) => <div class="small">{x.identifier} · {x.why}</div>)}</Notice>}
      <div class="meters">
        <Meter label="Overall" value={flow.overall} note="5 phases, equal weight" />
        <Meter label={flow.phase ? 'Phase ' + flow.phase : 'Intake'} value={phase ? phase.percent : null} note={phase ? `${phase.done} of ${phase.total} merged` : 'not planned yet'} />
        <Meter label="Issued" value={flow.tasks.length ? flow.tasks.filter((t) => t.status === 'done').length * 100 / flow.tasks.length : null} note={`${flow.tasks.length} cards on the board`} />
      </div>
      <div class="split">
        <Plan flow={flow} />
        <Chat flow={flow} onSend={(text) => act('intent', { text })} />
      </div>
      <Card title="Activity"><ul class="log-list">{[...flow.log].reverse().slice(0, 30).map((l) => <li><span class="muted">{time(l.slice(0, 24))}</span> {l.slice(25)}</li>)}</ul></Card>
    </div>
  );
}

function Plan({ flow }: { flow: Flow }) {
  const byPhase = [1, 2, 3, 4, 5].map((n) => ({ n, items: flow.nodes.filter((x) => x.phase === n), p: flow.phases.find((p) => p.phase === n)! }));
  return (
    <Card title="Plan" actions={<span class="muted small">current phase in detail, later phases as outline</span>}>
      {!flow.nodes.length ? <Empty>{flow.running ? 'The CTO is planning…' : 'No plan yet. Start makes the CTO plan phase 1 from the GDD.'}</Empty> :
        byPhase.filter((g) => g.items.length).map((g) => (
          <div class={'phase' + (g.n === flow.phase ? ' phase-on' : '')}>
            <div class="phase-head"><b>Phase {g.n}</b><span class="muted small">{g.p.done}/{g.p.total} merged</span></div>
            {g.items.map((x) => <PlanItem x={x} />)}
          </div>))}
    </Card>
  );
}
function PlanItem({ x }: { x: Node }) {
  return (
    <details class="item">
      <summary><Badge tone={statusTone(x.status)}>{x.status}</Badge> <span class="mono small">{x.id}</span> {x.title} <span class="muted small">· {x.department}</span>
        {x.identifier && <a class="small" href={'#/tasks/' + x.issue}> {x.identifier}</a>}</summary>
      <p class="pre small">{x.body}</p>
      {x.after.length > 0 && <p class="small muted">after {x.after.join(', ')}</p>}
    </details>
  );
}

function Chat({ flow, onSend }: { flow: Flow; onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight); }, [flow.chat.length]);
  const send = async () => { if (!text.trim()) return; if (await onSend(text.trim())) { setText(''); toast(flow.running ? 'Sent: the CTO answers before the next merge' : 'Queued for Start'); } };
  return (
    <Card title="CTO" class="chat">
      <div class="messages" ref={box}>
        {!flow.chat.length ? <Empty>Send a priority, a change or a question. The CTO answers here and updates the plan.</Empty> :
          flow.chat.map((m) => (
            <div class={'msg ' + (m.who === 'Client' ? 'msg-me' : 'msg-cto')}>
              <small class="muted">{m.who} · {time(m.at)}{m.pending ? (flow.running ? ' · pending' : ' · queued') : ''}</small>
              <div class="pre">{m.text}</div>
            </div>))}
      </div>
      <textarea rows={3} value={text} placeholder="Message to the CTO (Ctrl+Enter)" onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void send(); } }} />
      <div class="row end">{flow.busy && <Badge tone="info">{flow.busy} working</Badge>}<Button kind="primary" disabled={!text.trim()} onClick={send}>Send</Button></div>
    </Card>
  );
}
