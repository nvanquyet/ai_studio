import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Button(p: { children: ComponentChildren; onClick?: () => unknown | Promise<unknown>; kind?: 'primary' | 'danger' | 'ghost'; disabled?: boolean; title?: string; type?: 'button' | 'submit' }) {
  const [busy, setBusy] = useState(false);
  return <button type={p.type ?? 'button'} title={p.title} class={cx('btn', p.kind && 'btn-' + p.kind)} disabled={p.disabled || busy}
    onClick={async () => { if (!p.onClick) return; setBusy(true); try { await p.onClick(); } finally { setBusy(false); } }}>{busy ? '…' : p.children}</button>;
}
export const Badge = (p: { tone?: 'ok' | 'bad' | 'warn' | 'info' | 'muted'; children: ComponentChildren }) => <span class={cx('badge', 'tone-' + (p.tone ?? 'muted'))}>{p.children}</span>;
export const Card = (p: { title?: ComponentChildren; actions?: ComponentChildren; children: ComponentChildren; class?: string }) => (
  <section class={cx('card', p.class)}>
    {(p.title || p.actions) && <header class="card-head"><h3>{p.title}</h3><div class="row">{p.actions}</div></header>}
    {p.children}
  </section>
);
export const Notice = (p: { tone?: 'bad' | 'warn' | 'info' | 'ok'; children: ComponentChildren }) => <div class={cx('notice', 'tone-' + (p.tone ?? 'info'))}>{p.children}</div>;
export const Empty = (p: { children: ComponentChildren }) => <p class="empty">{p.children}</p>;
export const Field = (p: { label: string; hint?: ComponentChildren; children: ComponentChildren }) => (
  <label class="field"><span class="field-label">{p.label}</span>{p.children}{p.hint && <small class="muted">{p.hint}</small>}</label>
);
export function Meter(p: { label: string; value: number | null; note?: string }) {
  return <div class="meter"><div class="meter-head"><span>{p.label}</span><b>{p.value == null ? '—' : Math.round(p.value) + '%'}</b></div>
    <div class="bar"><i style={{ width: Math.min(100, p.value ?? 0) + '%' }} /></div>{p.note && <small class="muted">{p.note}</small>}</div>;
}
export const statusTone = (s: string): 'ok' | 'bad' | 'warn' | 'info' | 'muted' =>
  /done|merged|ok|ready|running/i.test(s) ? 'ok' : /fail|block|error|park|bad|cancel/i.test(s) ? 'bad' : /review|warn|quota|wait/i.test(s) ? 'warn' : /progress|todo|current/i.test(s) ? 'info' : 'muted';

// Toasts: one at a time, bottom right.
let push: ((t: { text: string; bad: boolean }) => void) | null = null;
export const toast = (text: string, bad = false) => push?.({ text, bad });
export function Toasts() {
  const [t, setT] = useState<{ text: string; bad: boolean } | null>(null);
  push = (x) => { setT(x); window.setTimeout(() => setT((cur) => (cur === x ? null : cur)), x.bad ? 9000 : 3500); };
  return t ? <div class={cx('toast', t.bad && 'toast-bad')} onClick={() => setT(null)}>{t.text}</div> : null;
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
