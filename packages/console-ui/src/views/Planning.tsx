import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AppInfo, Flow, Node } from '../types';
import { Badge, Card, Empty, cx, statusTone } from '../ui';
import { CardPanel, waitReason } from './CardPanel';

type View = 'board' | 'graph';
const LANES = [
  { id: 'waiting', label: 'Waiting', test: (n: Node, all: Node[]) => !!waitReason(n, all) && !['in_progress', 'in_review'].includes(n.status) },
  { id: 'ready', label: 'Ready / to do', test: (n: Node, all: Node[]) => !waitReason(n, all) && ['todo', 'backlog', 'planned'].includes(n.status) },
  { id: 'doing', label: 'In progress', test: (n: Node) => n.status === 'in_progress' },
  { id: 'review', label: 'QA & review', test: (n: Node) => n.status === 'in_review' },
  { id: 'merged', label: 'Merged', test: (n: Node) => n.status === 'merged' },
] as const;

/** The plan in detail: every card with what it waits for, what is running, and its controls. Board by state, or the dependency graph. */
export function Planning({ info, flow }: { info: AppInfo; flow: Flow | null }) {
  const [view, setView] = useState<View>('board');
  const [sel, setSel] = useState<string | null>(null);
  const [phase, setPhase] = useState<number | 0>(0);
  if (!flow) return <Empty>Loading…</Empty>;
  const nodes = flow.nodes.filter((n) => !phase || n.phase === phase);
  const picked = flow.nodes.find((n) => n.id === sel);
  return (
    <div class="stack">
      <div class="page-head row spread"><div><h2>Planning</h2><p class="muted">The CTO details the current phase; later phases stay an outline until they open. Click a card for what it waits for, its work and the controls.</p></div>
        <div class="row"><select value={phase} onChange={(e) => setPhase(Number(e.currentTarget.value))}><option value={0}>all phases</option>{[1, 2, 3, 4, 5].map((p) => <option value={p}>phase {p}{p === flow.phase ? ' (now)' : ''}</option>)}</select>
          <div class="tabs">{(['board', 'graph'] as const).map((v) => <button class={cx('tab', view === v && 'on')} onClick={() => setView(v)}>{v === 'board' ? 'Board' : 'Dependencies'}</button>)}</div></div></div>
      {picked && <CardPanel n={picked} flow={flow} project={info.game!.id} onClose={() => setSel(null)} onPick={setSel} />}
      {!flow.nodes.length ? <Card><Empty>No plan yet. Start makes the CTO plan phase 1 from the GDD.</Empty></Card>
        : view === 'board' ? <Board nodes={nodes} all={flow.nodes} sel={sel} pick={setSel} /> : <Graph nodes={nodes} flow={flow} sel={sel} pick={setSel} />}
    </div>
  );
}

function Tile({ n, all, on, pick }: { n: Node; all: Node[]; on: boolean; pick: (id: string) => void }) {
  const why = waitReason(n, all);
  return (
    <button class={cx('tile', on && 'on', n.work?.held && 'held')} onClick={() => pick(n.id)}>
      <span class="row spread"><span class="mono small">{n.identifier ?? n.id}</span><Badge tone={statusTone(n.status)}>{n.status.replace('_', ' ')}</Badge></span>
      <span class="tile-title">{n.title}</span>
      <small class="muted">{n.department}{n.work?.worker ? ' · ' + n.work.worker : ''}{n.work?.runs ? ` · ${n.work.runs} runs` : ''}</small>
      {why && <small class={/held|parked|decision/.test(why) ? 'warn-text' : 'muted'}>{why}</small>}
    </button>
  );
}

function Board({ nodes, all, sel, pick }: { nodes: Node[]; all: Node[]; sel: string | null; pick: (id: string) => void }) {
  return (
    <div class="board">{LANES.map((l) => { const items = nodes.filter((n) => l.test(n, all)); return (
      <section class="lane"><header><b>{l.label}</b> <span class="muted">{items.length}</span></header>
        {items.map((n) => <Tile n={n} all={all} on={sel === n.id} pick={pick} />)}</section>); })}</div>
  );
}

function Graph({ nodes, flow, sel, pick }: { nodes: Node[]; flow: Flow; sel: string | null; pick: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<{ d: string; cls: string }[]>([]);
  const depth = new Map<string, number>();
  const dOf = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!; if (seen.has(id)) return 0; seen.add(id);
    const n = flow.nodes.find((x) => x.id === id); const d = n ? Math.max(0, ...n.after.map((a) => dOf(a, seen) + 1)) : 0; depth.set(id, d); return d;
  };
  nodes.forEach((n) => dOf(n.id));
  const near = new Set(sel ? [sel, ...(flow.nodes.find((n) => n.id === sel)?.after ?? []), ...flow.nodes.filter((n) => n.after.includes(sel)).map((n) => n.id)] : []);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const r0 = el.getBoundingClientRect(); const out: { d: string; cls: string }[] = [];
    for (const n of nodes) for (const a of n.after) {
      const from = el.querySelector<HTMLElement>(`[data-id="${CSS.escape(a)}"]`), to = el.querySelector<HTMLElement>(`[data-id="${CSS.escape(n.id)}"]`);
      if (!from || !to) continue;
      const f = from.getBoundingClientRect(), t = to.getBoundingClientRect();
      const x1 = f.right - r0.left + el.scrollLeft, y1 = f.top + f.height / 2 - r0.top + el.scrollTop, x2 = t.left - r0.left + el.scrollLeft, y2 = t.top + t.height / 2 - r0.top + el.scrollTop;
      const mx = (x1 + x2) / 2;
      const done = flow.nodes.find((x) => x.id === a)?.status === 'merged';
      out.push({ d: `M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`, cls: cx(done ? 'done' : 'open', sel && (a === sel || n.id === sel) && 'hot') });
    }
    setLines(out);
  }, [nodes.map((n) => n.id + n.status).join(), sel]);
  const phases = [1, 2, 3, 4, 5].filter((p) => nodes.some((n) => n.phase === p));
  return (
    <div class="dag" ref={box}>
      <svg class="dag-lines">{lines.map((l) => <path d={l.d} class={l.cls} />)}</svg>
      {phases.map((p) => {
        const items = nodes.filter((n) => n.phase === p); const ds = items.map((n) => depth.get(n.id) ?? 0); const min = Math.min(...ds); const cols = Math.max(...ds) - min + 1;
        const ph = flow.phases.find((x) => x.phase === p);
        return (
          <section class={cx('dag-phase', p === flow.phase && 'on')}>
            <header><b>Phase {p}</b> <span class="muted small">{ph ? `${ph.done}/${ph.total} merged` : ''}</span></header>
            <div class="dag-cols" style={{ gridTemplateColumns: `repeat(${cols}, 220px)` }}>
              {Array.from({ length: cols }, (_, c) => <div class="dag-col">{items.filter((n) => (depth.get(n.id) ?? 0) - min === c).map((n) => (
                <div data-id={n.id} class={cx(sel && !near.has(n.id) && 'dim')}><Tile n={n} all={flow.nodes} on={sel === n.id} pick={pick} /></div>))}</div>)}
            </div>
          </section>);
      })}
      <p class="small muted">Arrow = "needs the output of". Solid: the earlier card is merged. Dashed: still open. Click a card to light up its chain.</p>
    </div>
  );
}
