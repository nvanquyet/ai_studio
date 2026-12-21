import { useEffect, useState } from 'preact/hooks';
import { get } from './api';
import { Button, cx, errText, toast } from './ui';

interface Listing { path: string | null; parent: string | null; dirs: string[]; files: { name: string; bytes: number }[]; places: { label: string; path: string }[] }
const join = (dir: string, name: string) => (/[\\/]$/.test(dir) ? dir + name : dir + (dir.includes('/') && !dir.includes('\\') ? '/' : '\\') + name);
const size = (b: number) => (b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.ceil(b / 1e3) + ' KB');

/**
 * Browse this PC's disk (the console lists it; a browser cannot give absolute paths). mode=folder picks a folder,
 * mode=files picks one or more files with the given extensions.
 */
export function FsPicker(p: { mode: 'folder' | 'files'; exts?: string[]; multiple?: boolean; start?: string; title: string; onPick: (paths: string[]) => void; onClose: () => void }) {
  const [at, setAt] = useState<string | null>(p.start || null);
  const [l, setL] = useState<Listing | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [typed, setTyped] = useState(p.start ?? '');
  useEffect(() => {
    get<Listing>(`/fs/list?${at ? 'path=' + encodeURIComponent(at) + '&' : ''}ext=${(p.exts ?? []).join(',')}`).then((x) => { setL(x); setTyped(x.path ?? ''); }).catch((e) => { toast(errText(e), true); if (at) setAt(null); });
  }, [at]);
  const toggle = (f: string) => { const n = new Set(p.multiple ? sel : []); n.has(f) ? n.delete(f) : n.add(f); setSel(n); };
  return (
    <div class="modal" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="modal-box">
        <header class="card-head"><h3>{p.title}</h3><button class="link" onClick={p.onClose}>Close</button></header>
        <div class="row">
          <Button kind="ghost" disabled={!l?.path} onClick={() => setAt(l?.parent ?? null)}>↑ Up</Button>
          <input value={typed} onInput={(e) => setTyped(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && setAt(typed.trim() || null)} placeholder="This PC" style={{ flex: 1, width: 'auto' }} />
          <Button onClick={() => setAt(typed.trim() || null)}>Go</Button>
        </div>
        <div class="row small">{l?.places.map((x) => <button class="tab" onClick={() => setAt(x.path)} title={x.path}>{x.label}</button>)}<button class="tab" onClick={() => setAt(null)}>This PC</button></div>
        <ul class="fs">
          {l?.dirs.map((d) => <li><a onClick={() => setAt(l.path ? join(l.path, d) : d)}>📁 {d}</a></li>)}
          {p.mode === 'files' && l?.path && l.files.map((f) => { const full = join(l.path!, f.name); return (
            <li class={cx(sel.has(full) && 'on')}><a onClick={() => toggle(full)}>{sel.has(full) ? '☑' : '☐'} {f.name} <small class="muted">{size(f.bytes)}</small></a></li>); })}
          {l && !l.dirs.length && !(p.mode === 'files' && l.files.length) && <li class="muted small">empty</li>}
        </ul>
        <footer class="row spread">
          <span class="small muted mono">{p.mode === 'folder' ? l?.path ?? 'pick a drive' : `${sel.size} file(s) selected${p.exts?.length ? ' · ' + p.exts.join(' ') : ''}`}</span>
          {p.mode === 'folder'
            ? <Button kind="primary" disabled={!l?.path} onClick={() => { p.onPick([l!.path!]); p.onClose(); }}>Use this folder</Button>
            : <Button kind="primary" disabled={!sel.size} onClick={() => { p.onPick([...sel]); p.onClose(); }}>Add {sel.size || ''}</Button>}
        </footer>
      </div>
    </div>
  );
}

/** Drop zone: dropped files are streamed to the console (${DATA}/uploads) and come back as paths on disk. */
export function DropZone(p: { exts: string[]; multiple?: boolean; label: string; onFiles: (paths: { path: string; name: string }[]) => void }) {
  const [over, setOver] = useState(false); const [progress, setProgress] = useState<string>('');
  const upload = (f: File) => new Promise<{ path: string; name: string }>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/studio-api/upload?name=' + encodeURIComponent(f.name));
    x.setRequestHeader('x-console-token', document.querySelector<HTMLMetaElement>('meta[name=console-token]')?.content ?? '');
    x.upload.onprogress = (e) => e.lengthComputable && setProgress(`${f.name} ${Math.round((e.loaded / e.total) * 100)}%`);
    x.onload = () => { const j = JSON.parse(x.responseText || '{}'); x.status === 200 ? resolve({ path: j.path, name: f.name }) : reject(new Error(j.error ?? 'upload failed')); };
    x.onerror = () => reject(new Error('upload failed'));
    x.send(f);
  });
  const take = async (list: FileList | null) => {
    const files = [...(list ?? [])].filter((f) => p.exts.some((e) => f.name.toLowerCase().endsWith(e)));
    if (!files.length) return toast('Accepted: ' + p.exts.join(' '), true);
    const out: { path: string; name: string }[] = [];
    try { for (const f of p.multiple ? files : files.slice(0, 1)) out.push(await upload(f)); p.onFiles(out); } catch (e) { toast(errText(e), true); }
    setProgress('');
  };
  return (
    <label class={cx('drop', over && 'drop-over')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer?.files ?? null); }}>
      <input type="file" hidden multiple={p.multiple} accept={p.exts.join(',')} onChange={(e) => void take(e.currentTarget.files)} />
      <span>{progress || p.label}</span><small class="muted">{p.exts.join(' ')} · drop here or click</small>
    </label>
  );
}
