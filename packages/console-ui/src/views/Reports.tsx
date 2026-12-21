import { useEffect, useState } from 'preact/hooks';
import { get, time } from '../api';
import type { AppInfo } from '../types';
import { Card, Empty, Notice, cx, errText } from '../ui';

interface FileRow { path: string; bytes: number; at: string }

/** ROOT/Reports: CHANGES.md, history.jsonl and one file per step (checks, setup, cto, milestones, tasks, ops). */
export function Reports({ info }: { info: AppInfo }) {
  const [files, setFiles] = useState<FileRow[] | null>(null); const [dir, setDir] = useState('');
  const [sel, setSel] = useState('CHANGES.md'); const [text, setText] = useState(''); const [err, setErr] = useState('');
  const [kind, setKind] = useState('all');
  useEffect(() => { get<{ dir: string; files: FileRow[] }>('/reports').then((r) => { setFiles(r.files); setDir(r.dir); }).catch((e) => setErr(errText(e))); }, []);
  useEffect(() => { if (!sel) return; setText(''); get<{ text: string }>('/reports?file=' + encodeURIComponent(sel)).then((r) => setText(r.text)).catch((e) => setText('(' + errText(e) + ')')); }, [sel]);
  if (err) return <Notice tone="bad">{err}</Notice>;
  const kinds = ['all', ...new Set((files ?? []).map((f) => (f.path.includes('/') ? f.path.split('/')[0]! : 'log')))];
  const shown = (files ?? []).filter((f) => kind === 'all' || (f.path.includes('/') ? f.path.split('/')[0] : 'log') === kind);
  return (
    <div class="stack">
      <div class="page-head"><h2>Reports</h2><p class="muted mono small">{dir || info.game!.layout?.reports}</p></div>
      <div class="master">
        <Card title={<div class="tabs">{kinds.map((k) => <button class={cx('tab', k === kind && 'on')} onClick={() => setKind(k)}>{k}</button>)}</div>}>
          {!files ? <Empty>Loading…</Empty> : !shown.length ? <Empty>No reports yet.</Empty> : (
            <ul class="list">{shown.map((f) => <li class={cx(sel === f.path && 'on')}><a onClick={() => setSel(f.path)}><span class="mono small">{f.path}</span><small class="muted">{time(f.at)} · {Math.ceil(f.bytes / 1024)} KB</small></a></li>)}</ul>)}
        </Card>
        <Card title={<span class="mono">{sel}</span>}>{text ? <pre class="doc">{text}</pre> : <Empty>Loading…</Empty>}</Card>
      </div>
    </div>
  );
}
