import { useEffect, useState } from 'preact/hooks';
import { get, post, time } from '../api';
import type { AppInfo, QuotaWindow, Snapshot, UsageAccount } from '../types';
import { Badge, Button, Card, Empty, Field, Notice, cx, errText, toast } from '../ui';

interface ModelOption { id: string; label: string; efforts: string[]; aliases?: string[] }
interface Catalog { source: 'cli' | 'cache' | 'configured' | 'signed-out' | 'unavailable'; checkedAt?: string; models: ModelOption[] }
interface Account { id: string; provider: string; kind: string; label: string; where: string; secretRef: string | null; catalog?: Catalog; state: { kind: string; text: string }; loginCommand: string | null; usedBy: { project: string; departments: string[] }[]; limits?: { monthlyTokens?: number; monthlyBudgetUsd?: number } }
interface Target { account: string; model: string; effort?: string }
interface Row extends Target { department: string; departmentName: string; mode: 'active' | 'deferred' | 'phase'; fromPhase: number; fallback?: Target | null; source: string }
interface View { accounts: Account[]; projects: { id: string; rows: Row[] }[]; models: Record<string, string[]>; efforts: Record<string, string[]>; homeBase: string }

/** Speed vs quality of a reasoning effort: what the picker shows next to each level. */
const EFFORT: Record<string, string> = { none: 'fastest, no thinking', minimal: 'very fast', low: 'fast · light tasks', medium: 'balanced', high: 'slower · careful', xhigh: 'slow · hard problems', max: 'slowest · deepest', ultra: 'slowest · deepest' };
const SPEED: Record<string, number> = { none: 5, minimal: 5, low: 4, medium: 3, high: 2, xhigh: 1, max: 1, ultra: 1 };
const signedIn = (k: string) => ['logged_in', 'api_key', 'no_login'].includes(k);
/** The CTO and the cross-reviewer act on their own judgement for many runs: they must not bill an API key by the token. */
const NO_API = new Set(['cto', 'cross-review']);

export function Team({ info, snap }: { info: AppInfo; snap: Snapshot | null }) {
  const [v, setV] = useState<View | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const load = (refresh = false) => { setBusy(refresh); return get<View>('/accounts' + (refresh ? '?refresh=1' : '')).then((x) => { setV(x); setErr(''); }).catch((e) => setErr(errText(e))).finally(() => setBusy(false)); };
  useEffect(() => { void load(); }, []);
  if (err) return <Notice tone="bad">{err}</Notice>;
  if (!v) return <Empty>Reading accounts and asking each CLI for its models…</Empty>;
  const rows = v.projects.find((p) => p.id === info.game!.id)?.rows ?? [];
  const active = new Set((snap?.flow?.roles ?? []).filter((r) => r.active).map((r) => r.role));
  return (
    <div class="stack">
      <div class="page-head row spread"><div><h2>Team & accounts</h2><p class="muted">Who works on this game, on which account and model. Models come from each CLI's own list (codex, claude, agy), not a fixed list.</p></div>
        <Button onClick={() => load(true)} disabled={busy}>{busy ? 'Checking…' : 'Re-check sign-ins & models'}</Button></div>
      <Accounts v={v} snap={snap} reload={() => load(true)} />
      <Roles v={v} rows={rows} active={active} game={info.game!.id} reload={() => load()} />
    </div>
  );
}

function Accounts({ v, snap, reload }: { v: View; snap: Snapshot | null; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  const usage = new Map<string, UsageAccount>((snap?.usage?.accounts ?? []).map((a) => [a.id, a]));
  const login = async (a: Account) => {
    try {
      const r = await post<{ note: string }>('/accounts/login', { id: a.id }); toast(r.note);
      // the sign-in finishes in the opened window and browser: re-check a few times
      for (const s of [20, 45, 90]) window.setTimeout(() => void post('/accounts/refresh').then(reload), s * 1000);
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <Card title="Accounts" actions={<Button onClick={() => setAdding(!adding)}>{adding ? 'Close' : '+ Add account'}</Button>}>
      {adding && <AddAccount v={v} done={() => { setAdding(false); reload(); }} />}
      <div class="accounts">
        {v.accounts.map((a) => {
          const u = usage.get(a.id); const q: QuotaWindow[] = snap?.balances?.[a.id] ?? [];
          return (
            <div class={cx('account', !signedIn(a.state.kind) && 'account-off')}>
              <div class="row spread"><div><b>{a.id}</b> <span class="muted small">{a.provider} · {a.kind === 'api_key' ? 'API key' : a.kind}</span><div class="small muted">{a.label}</div></div>
                <Badge tone={signedIn(a.state.kind) ? 'ok' : a.state.kind === 'unknown' ? 'warn' : 'bad'}>{signedIn(a.state.kind) ? 'ready' : a.state.kind === 'unknown' ? 'not checked' : 'signed out'}</Badge></div>
              <p class="small">{a.state.text}</p>
              {a.kind === 'subscription' && <Button kind={signedIn(a.state.kind) ? 'ghost' : 'primary'} onClick={() => login(a)}>{signedIn(a.state.kind) ? 'Sign in again' : 'Sign in'}</Button>}
              {a.kind === 'api_key' && <ApiKey a={a} done={reload} />}
              {q.length > 0 && <div class="quota">{q.map((w) => (
                <div><span class="small">{w.name}</span><div class="bar"><i class={w.remaining < 15 ? 'bad' : w.remaining < 40 ? 'warn' : ''} style={{ width: `${w.remaining}%` }} /></div><small class="muted">{w.remaining}% left{w.reset ? ' · resets ' + time(w.reset) : ''}</small></div>))}</div>}
              {u && <p class="small muted">This month: {u.tokens.toLocaleString()} tokens{u.costUsd ? ` · $${u.costUsd.toFixed(2)}` : ''} · {u.subRuns + u.apiRuns} runs
                {u.percentTokens != null && ` · ${u.percentTokens}% of token limit`}{u.percentBudget != null && ` · ${u.percentBudget}% of budget`}</p>}
              <p class="small muted">Models: {a.catalog ? `${a.catalog.models.length} (${a.catalog.source === 'cli' ? 'from the CLI' : a.catalog.source === 'cache' ? 'cached' : a.catalog.source})` : '—'}
                {a.usedBy.length ? ' · used by ' + a.usedBy.map((x) => `${x.project} (${x.departments.join(', ')})`).join('; ') : ' · not used'}</p>
            </div>);
        })}
      </div>
      <p class="small muted">Quota windows (5-hour, weekly…) are read from the provider while agents run; tokens and cost are counted by the studio. A subscription signs in through its own CLI in a window that opens here; an API key is stored as a Paperclip secret and never shown again.</p>
    </Card>
  );
}

function ApiKey({ a, done }: { a: Account; done: () => void }) {
  const [key, setKey] = useState('');
  const save = async () => { try { await post('/secrets', { name: a.secretRef, value: key.trim() }); setKey(''); toast('Key stored'); done(); } catch (e) { toast(errText(e), true); } };
  return <div class="row"><input type="password" value={key} onInput={(e) => setKey(e.currentTarget.value)} placeholder={a.state.kind === 'api_key' ? 'replace key…' : 'paste the API key'} style={{ flex: 1, width: 'auto' }} /><Button kind="primary" disabled={key.trim().length < 8} onClick={save}>Save key</Button></div>;
}

function AddAccount({ v, done }: { v: View; done: () => void }) {
  const providers = [...new Set([...v.accounts.map((a) => a.provider), ...Object.keys(v.models)])];
  const [f, setF] = useState({ id: '', provider: providers[0] ?? 'claude', kind: 'subscription', label: '', key: '' });
  const set = (k: keyof typeof f) => (e: Event) => setF({ ...f, [k]: (e.currentTarget as HTMLInputElement).value });
  const secret = f.id.toUpperCase().replace(/-/g, '_') + '_KEY';
  const save = async () => {
    try {
      const account = f.kind === 'api_key' ? { provider: f.provider, kind: 'api_key', label: f.label, secretRef: secret } : { provider: f.provider, kind: 'subscription', label: f.label, home: `${v.homeBase}\\${f.id}` };
      await post('/config', { edit: { op: 'account-upsert', id: f.id, account } });
      if (f.kind === 'api_key' && f.key.trim()) await post('/secrets', { name: secret, value: f.key.trim() });
      toast(f.kind === 'api_key' ? 'Account added' : 'Account added: press Sign in on it'); done();
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <div class="subcard">
      <div class="grid3">
        <Field label="Id" hint="kebab-case, e.g. claude-team-2"><input value={f.id} onInput={set('id')} /></Field>
        <Field label="Provider"><select value={f.provider} onChange={set('provider')}>{providers.map((p) => <option>{p}</option>)}</select></Field>
        <Field label="Type"><select value={f.kind} onChange={set('kind')}><option value="subscription">Subscription (sign in)</option><option value="api_key">API key (pay per token)</option></select></Field>
      </div>
      <Field label="Label" hint="who or what this login is"><input value={f.label} onInput={set('label')} placeholder="Claude Max – studio 2" /></Field>
      {f.kind === 'api_key' && <Field label="API key" hint={`stored as Paperclip secret ${secret}`}><input type="password" value={f.key} onInput={set('key')} /></Field>}
      {f.kind === 'api_key' && <Notice tone="warn">API keys bill per token. They are not allowed for the CTO and the cross-reviewer, which run long and often.</Notice>}
      <div class="row end"><Button kind="primary" disabled={!/^[a-z][a-z0-9-]{1,39}$/.test(f.id) || f.label.length < 3} onClick={save}>Add account</Button></div>
    </div>
  );
}

function Roles({ v, rows, active, game, reload }: { v: View; rows: Row[]; active: Set<string>; game: string; reload: () => void }) {
  const [edit, setEdit] = useState<Record<string, Row>>({});
  const dirty = Object.keys(edit).length > 0;
  const acc = (id: string) => v.accounts.find((a) => a.id === id);
  const models = (id: string): ModelOption[] => { const a = acc(id); if (!a) return []; const c = a.catalog?.models ?? []; return c.length ? c : (v.models[a.provider] ?? []).map((m) => ({ id: m, label: m, efforts: v.efforts[a.provider] ?? [] })); };
  const change = (r: Row, patch: Partial<Row>) => {
    const n = { ...r, ...(edit[r.department] ?? {}), ...patch };
    if (patch.account) { const ms = models(patch.account); if (!ms.some((m) => m.id === n.model)) n.model = ms[0]?.id ?? n.model; }
    const m = models(n.account).find((x) => x.id === n.model); if (n.effort && m && m.efforts.length && !m.efforts.includes(n.effort)) n.effort = m.efforts.includes('medium') ? 'medium' : m.efforts[0];
    setEdit({ ...edit, [r.department]: n });
  };
  const save = async () => {
    const routes = Object.fromEntries(Object.entries(edit).map(([k, r]) => [k, { account: r.account, model: r.model, ...(r.effort ? { effort: r.effort } : {}), mode: r.mode, fromPhase: r.fromPhase, fallback: r.fallback ?? null }]));
    const bad = Object.entries(edit).find(([k, r]) => NO_API.has(k) && [r.account, r.fallback?.account].some((a) => a && acc(a)?.kind === 'api_key'));
    if (bad) return toast(`${bad[1].departmentName} cannot run on an API key account`, true);
    try { await post('/config', { edit: { op: 'project-routes', project: game, routes } }); toast('Roles saved: they apply from the next run'); setEdit({}); reload(); } catch (e) { toast(errText(e), true); }
  };
  return (
    <Card title="Roles of this game" actions={dirty && <><Button kind="ghost" onClick={() => setEdit({})}>Discard</Button><Button kind="primary" onClick={save}>Save {Object.keys(edit).length} change(s)</Button></>}>
      <table class="table small roles">
        <thead><tr><th>Role</th><th>Account</th><th>Model</th><th>Effort · speed</th><th>Fallback when quota is out</th><th>Works</th></tr></thead>
        <tbody>{rows.map((r0) => {
          const r = { ...r0, ...(edit[r0.department] ?? {}) }; const ms = models(r.account); const m = ms.find((x) => x.id === r.model);
          const accounts = v.accounts.filter((a) => !(NO_API.has(r.department) && a.kind === 'api_key'));
          return (
            <tr class={cx(edit[r0.department] && 'changed')}>
              <td><b>{r.departmentName}</b>{active.has(r.department) && <Badge tone="ok">active</Badge>}<div class="muted mono">{r.department}</div></td>
              <td><select value={r.account} onChange={(e) => change(r0, { account: e.currentTarget.value })}>{accounts.map((a) => <option value={a.id}>{a.id}{signedIn(a.state.kind) ? '' : ' (signed out)'}</option>)}</select></td>
              <td><select value={r.model} onChange={(e) => change(r0, { model: e.currentTarget.value })}>{!m && <option value={r.model}>{r.model} (not in list)</option>}{ms.map((x) => <option value={x.id}>{x.label}</option>)}</select></td>
              <td>{m && m.efforts.length ? <><select value={r.effort ?? ''} onChange={(e) => change(r0, { effort: e.currentTarget.value || undefined })}><option value="">default</option>{m.efforts.map((x) => <option value={x}>{x}</option>)}</select>
                <div class="muted">{r.effort ? <>{'●'.repeat(SPEED[r.effort] ?? 3)}{'○'.repeat(5 - (SPEED[r.effort] ?? 3))} {EFFORT[r.effort]}</> : 'model default'}</div></> : <span class="muted">—</span>}</td>
              <td><select value={r.fallback?.account ?? ''} onChange={(e) => { const id = e.currentTarget.value; change(r0, { fallback: id ? { account: id, model: models(id).find((x) => x.id === r.model)?.id ?? models(id)[0]?.id ?? r.model } : null }); }}>
                <option value="">none</option>{accounts.filter((a) => a.id !== r.account).map((a) => <option value={a.id}>{a.id}</option>)}</select>
                {r.fallback && <select value={r.fallback.model} onChange={(e) => change(r0, { fallback: { ...r.fallback!, model: e.currentTarget.value } })}>{models(r.fallback.account).map((x) => <option value={x.id}>{x.label}</option>)}</select>}</td>
              <td><select value={r.mode} onChange={(e) => change(r0, { mode: e.currentTarget.value as Row['mode'] })}><option value="active">always</option><option value="phase">from phase…</option><option value="deferred">off</option></select>
                {r.mode === 'phase' && <select value={r.fromPhase} onChange={(e) => change(r0, { fromPhase: Number(e.currentTarget.value) })}>{[1, 2, 3, 4, 5].map((n) => <option value={n}>phase {n}</option>)}</select>}</td>
            </tr>);
        })}</tbody>
      </table>
      <p class="small muted">Effort: higher thinks longer (better on hard work, slower, uses more quota). When an account runs out of quota or is down, its roles switch to the fallback until it is back.</p>
    </Card>
  );
}
