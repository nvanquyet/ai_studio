// All calls go to the console that served this page. Writes carry the per-run token (from the page) and a same-origin Origin.
const meta = (n: string) => document.querySelector<HTMLMetaElement>(`meta[name=${n}]`)?.content ?? '';
const token = () => meta('console-token');

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

async function parse<T>(r: Response): Promise<T> {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status, (j as { error?: string; issues?: string[] }).error ?? (j as { issues?: string[] }).issues?.join('; ') ?? `HTTP ${r.status}`);
  return j as T;
}
export const get = <T>(path: string) => fetch('/studio-api' + path, { credentials: 'same-origin' }).then((r) => parse<T>(r));
export const post = <T>(path: string, body: unknown = {}) => fetch('/studio-api' + path, {
  method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-console-token': token() }, body: JSON.stringify(body),
}).then((r) => parse<T>(r));
/** auth endpoints need no token (the login page has none yet) */
export const authPost = <T>(a: string, body: unknown = {}) => fetch('/studio-api/auth/' + a, {
  method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => parse<T>(r));

/** Live snapshots (server-sent events). Returns a stop function. */
export function stream<T>(project: string, onData: (s: T) => void, onState: (live: boolean) => void): () => void {
  let es: EventSource | null = null; let stopped = false; let retry: number | undefined;
  const open = () => {
    es = new EventSource('/studio-api/stream?project=' + encodeURIComponent(project));
    es.addEventListener('snapshot', (e) => { onState(true); try { onData(JSON.parse((e as MessageEvent).data)); } catch { /* ignore */ } });
    es.onerror = () => { onState(false); es?.close(); if (!stopped) retry = window.setTimeout(open, 3000); };
  };
  open();
  return () => { stopped = true; clearTimeout(retry); es?.close(); };
}

export const time = (iso?: string | number | null) => {
  if (!iso) return '';
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return String(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
