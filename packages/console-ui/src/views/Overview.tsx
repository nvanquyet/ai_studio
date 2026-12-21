import { useEffect, useRef, useState } from 'preact/hooks';
import { createGraph, type Office } from '@office';
import type { AppInfo, GraphNode, Snapshot } from '../types';
import { Badge, Card, Meter, cx } from '../ui';
import { FlowMap, stageOf } from './FlowMap';

const MODES = [['2d', '2D'], ['25d', '2.5D'], ['3d', '3D']] as const;

/** The live studio floor: every agent in its department room, walking to reviews; plus where the flow is now. */
export function Overview({ info, snap }: { info: AppInfo; snap: Snapshot | null }) {
  const canvas = useRef<HTMLCanvasElement>(null); const office = useRef<Office | null>(null);
  const [mode, setMode] = useState<'2d' | '25d' | '3d'>((localStorage.getItem('office-mode') as '25d') ?? '25d');
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { if (!canvas.current) return; office.current = createGraph(canvas.current, { onSelect: (id) => setSel(id) }); office.current.setMode(mode); }, []);
  useEffect(() => { if (snap) office.current?.setSnapshot(snap); }, [snap]);
  useEffect(() => { office.current?.setMode(mode); localStorage.setItem('office-mode', mode); }, [mode]);
  const flow = snap?.flow;
  const nodes = (snap?.nodes as GraphNode[] | undefined) ?? [];
  const picked = nodes.find((n) => n.id === sel);
  const agents = nodes.filter((n) => n.kind === 'agent');
  const running = agents.filter((n) => n.status === 'running').length;
  return (
    <div class="stack">
      <div class="page-head row spread"><div><h2>{info.game!.name}</h2><p class="muted">Live studio floor. Drag to orbit (3D), wheel to zoom, click an agent.</p></div>
        <div class="tabs">{MODES.map(([m, l]) => <button class={cx('tab', mode === m && 'on')} onClick={() => setMode(m)}>{l}</button>)}</div></div>
      {flow && <FlowMap at={stageOf({ setup: [], running: flow.running, started: flow.phase > 0 || flow.running, busy: flow.busy, nodes: flow.nodes.length })} stop={flow.autoPaused ?? (flow.running ? null : flow.ready ? 'Paused: Start in Production' : 'Waiting for Brief & GDD')} compact />}
      <div class="office-wrap">
        <canvas ref={canvas} class="office" />
        <div class="office-side">
          <div class="meters one">
            <Meter label="Overall" value={flow?.overall ?? null} note={flow ? `phase ${flow.phase}/5` : ''} />
          </div>
          <div class="facts col"><span>Agents <b>{agents.length}</b></span><span>Working now <b>{running}</b></span><span>Cards <b>{flow?.tasks.length ?? 0}</b></span>
            <span>Parked <b>{flow?.parked.length ?? 0}</b></span>{flow?.busy && <span>Busy: <b>{flow.busy}</b></span>}</div>
          {picked ? <Card title={picked.label} actions={<Badge>{picked.status}</Badge>}><p class="small">{picked.kind}{picked.department ? ' · ' + picked.department : ''}{picked.account ? ' · ' + picked.account : ''}</p>{picked.sub && <p class="small pre">{picked.sub}</p>}
            {picked.kind === 'agent' && <a class="btn" href="#/agents">History</a>}{picked.kind === 'issue' && picked.ref && <a class="btn" href={'#/tasks/' + picked.ref}>Open card</a>}</Card>
            : <p class="small muted">Click an agent or room for details.</p>}
        </div>
      </div>
    </div>
  );
}
