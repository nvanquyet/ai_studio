import { useEffect, useState } from 'preact/hooks';
import { get, time } from '../api';
import type { AppInfo, Flow, TaskDetail, TaskRow } from '../types';
import { Badge, Card, Empty, Notice, cx, errText, statusTone } from '../ui';

const selected = () => location.hash.split('/')[2] ?? '';

/** Cards on the board, newest first; one card's full trail: steps, checks, diff, comments. */
export function Tasks({ info, flow }: { info: AppInfo; flow: Flow | null }) {
  const id = info.game!.id;
  const [rows, setRows] = useState<TaskRow[] | null>(null);
  const [sel, setSel] = useState(selected());
  const [filter, setFilter] = useState('');
  useEffect(() => { get<{ tasks: TaskRow[] }>('/tasks?project=' + id).then((r) => setRows(r.tasks)).catch(() => setRows([])); }, [flow?.tasks.length, flow?.tasks.map((t) => t.status).join()]);
  useEffect(() => { const on = () => setSel(selected()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  const shown = (rows ?? []).filter((r) => !filter || (r.identifier + ' ' + r.title + ' ' + r.status + ' ' + (r.department ?? '')).toLowerCase().includes(filter.toLowerCase()));
  return (
    <div class="stack">
      <div class="page-head"><h2>Tasks</h2><p class="muted">Every card the dispatcher issued. A card goes: work → QA tests → independent review → (CTO for L2) → merge.</p></div>
      <div class="master">
        <Card title={<input class="search" placeholder="Filter" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} />}>
          {!rows ? <Empty>Loading…</Empty> : !shown.length ? <Empty>No cards yet.</Empty> : (
            <ul class="list">{shown.map((r) => (
              <li class={cx(sel === r.id && 'on')}><a href={'#/tasks/' + r.id}>
                <span class="row spread"><span class="mono small">{r.identifier}</span><Badge tone={statusTone(r.status)}>{r.status}</Badge></span>
                <span>{r.title.replace(/^\[[^\]]+\]\s*/, '')}</span>
                <small class="muted">{r.department ?? '—'} · {time(r.updatedAt)}</small>
              </a></li>))}</ul>)}
        </Card>
        {sel ? <TaskView project={id} issue={sel} /> : <Card><Empty>Pick a card.</Empty></Card>}
      </div>
    </div>
  );
}

function TaskView({ project, issue }: { project: string; issue: string }) {
  const [d, setD] = useState<TaskDetail | null>(null); const [err, setErr] = useState('');
  useEffect(() => { setD(null); setErr(''); get<TaskDetail>(`/tasks/${issue}?project=${project}`).then(setD).catch((e) => setErr(errText(e))); }, [issue]);
  if (err) return <Card><Notice tone="bad">{err}</Notice></Card>;
  if (!d) return <Card><Empty>Loading…</Empty></Card>;
  const c = d.evidence?.checks;
  return (
    <Card title={<span><span class="mono">{d.task.identifier}</span> {d.task.title.replace(/^\[[^\]]+\]\s*/, '')}</span>} actions={<Badge tone={statusTone(d.task.status)}>{d.task.status}</Badge>}>
      <ol class="steps">{d.steps.map((s) => <li class={'st-' + s.state}><b>{s.label}</b>{s.note && <small class="muted"> · {s.note}</small>}</li>)}</ol>
      {d.evidence?.parkedWhy && <Notice tone="bad">Parked: {d.evidence.parkedWhy}</Notice>}
      {d.evidence?.error && !d.evidence.parkedWhy && <Notice tone="warn">{d.evidence.error}</Notice>}
      {c?.test && <details open><summary>QA tests</summary><pre class="log">{c.test}</pre></details>}
      {c?.review && <details open><summary>Independent review</summary><pre class="log">{c.review}</pre></details>}
      {c?.cto && <details><summary>CTO decision</summary><pre class="log">{c.cto}</pre></details>}
      <details><summary>Assignment</summary><p class="pre small">{d.description}</p></details>
      {d.files.length > 0 && <details><summary>Files ({d.files.length})</summary><ul class="small mono">{d.files.map((f) => <li>{f.path} <span class="muted">{f.kind}</span></li>)}</ul></details>}
      {d.diff && <details><summary>Diff{d.diffTruncated ? ' (truncated)' : ''}</summary><pre class="diff">{d.diff.split('\n').map((l) => <div class={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>{l || ' '}</div>)}</pre></details>}
      <h4>Comments</h4>
      {!d.comments.length ? <Empty>No comments.</Empty> : d.comments.map((m) => <div class="comment"><small class="muted">{m.who} · {time(m.at)}</small><div class="pre small">{m.body}</div></div>)}
      {d.workspace && <p class="small muted mono">{d.workspace.branch} ← {d.workspace.base} · {d.workspace.cwd}</p>}
    </Card>
  );
}
