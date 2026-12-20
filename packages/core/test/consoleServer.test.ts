import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startConsole, type ConsoleHandle, type PaperclipApi } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studio-console-'));
const configDir = path.join(tmp, 'studio', 'config');
cpSync(path.resolve(here, '../../../config'), configDir, { recursive: true });
// API-key accounts for the key-storing tests (the real registry ships none: keys are added by the user)
appendFileSync(path.join(configDir, 'accounts.yaml'), '\n  claude-api-demo:\n    provider: claude\n    kind: api_key\n    label: demo\n    secretRef: DEMO_ANTHROPIC_KEY\n');
// A second, test-only project, so the tests never depend on which projects the real install has.
writeFileSync(path.join(configDir, 'projects', 'sandbox.yaml'), 'version: 1\nid: sandbox\nname: Sandbox (test only)\nrepo: ${PROJECTS}\\sandbox\nengine: none\nprofile: lean\ntest:\n  command: node --version\n');

const CID = '11111111-1111-1111-1111-111111111111';
const APPROVAL = '22222222-2222-2222-2222-222222222222';
const calls: { method: string; route: string; body?: unknown }[] = [];
let secrets: { id: string; name: string }[] = [];
const api: PaperclipApi = {
  async request<T>(method: string, route: string, body?: unknown) {
    calls.push({ method, route, body });
    if (method === 'GET') {
      if (route === '/companies') return [{ id: CID, name: 'AI Game Studio' }] as T;
      if (route === '/approvals/' + APPROVAL) return { payload: { kind: 'paid' } } as T;
      if (route.startsWith('/approvals/')) return { payload: { kind: 'studio-l2-merge' } } as T;
      if (route.endsWith('/approvals')) return [{ id: APPROVAL, status: 'pending', createdAt: '2026-12-14T00:00:00Z', payload: { kind: 'studio-l2-merge', issueId: 'i1', issueIdentifier: 'AIG-9', title: 'Approve merge: AIG-9', summary: 'x', reasons: ['r'], changedPaths: ['design/gdd/a.md'], checks: { qa: 'pass', crossReview: 'approved' } } }] as T;
      if (route.endsWith('/secrets')) return secrets as T;
      return [] as T;
    }
    if (route.endsWith('/secrets') && method === 'POST') { secrets.push({ id: 's1', name: (body as { name: string }).name }); return { id: 's1' } as T; }
    return { ok: true } as T;
  },
};

let c: ConsoleHandle;
beforeAll(async () => {
  c = await startConsole({ api, configDir, modelCatalogs: async () => ({
    'codex-main': { source:'cli', models:[
      {id:'gpt-6.3-astra',label:'GPT-6.3-Astra',efforts:['low','high','xhigh']},
      {id:'gpt-5.6-luna',label:'Luna',efforts:['low','medium','high']},
    ] },
    'antigravity-main': { source:'cli', models:[{id:'gemini-4-hydrogen-high',label:'Hydrogen',efforts:['medium','high']}] },
  }), homeDir: 'C:\\Users\\QuyetNV', loginStates: async () => ({}), applyToAgents: async (p) => `applied ${p}` }, { port: 0, pollMs: 50 });
});
afterAll(async () => { await c.close(); rmSync(tmp, { recursive: true, force: true }); });

const post = (p: string, body: unknown, over: Record<string, string> = {}) => fetch(c.origin + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-console-token': c.token, origin: c.origin, ...over }, body: JSON.stringify(body) });

describe('console server security', () => {
  it('serves the page with the token and a strict CSP', async () => {
    const r = await fetch(c.origin + '/studio/');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toMatch(/default-src 'self'/);
    expect(await r.text()).toContain(c.token);
  });
  it('refuses a foreign Host header (DNS rebinding)', async () => {
    const status = await new Promise<number>((resolve) => { const req = http.request({ host: '127.0.0.1', port: c.port, path: '/studio-api/snapshot', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }); req.end(); });
    expect(status).toBe(403);
  });
  it('writes need the token AND a same-origin Origin', async () => {
    const body = { note: 'x' };
    expect((await post(`/studio-api/approvals/${APPROVAL}/approve`, body, { 'x-console-token': 'wrong' })).status).toBe(403);
    expect((await post(`/studio-api/approvals/${APPROVAL}/approve`, body, { origin: 'http://evil.example' })).status).toBe(403);
    expect((await fetch(c.origin + `/studio-api/approvals/${APPROVAL}/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect(calls.some((x) => x.route.includes('/approve'))).toBe(false);
  });
  it('rejects an oversized body', async () => {
    const r = await post('/studio-api/config', { edit: 'x'.repeat(100_000) }).catch(() => null);
    expect(r === null || r.status >= 400).toBe(true);
  });
});

describe('console server features', () => {
  it('keeps internal L2 off the Client dashboard', async () => {
    const s = await (await fetch(c.origin + '/studio-api/snapshot?project=demo')).json() as { cards: { approvalId: string; issueIdentifier: string }[]; nodes: { id: string }[]; stats: { pendingCards: number } };
    expect(s.cards).toEqual([]);
    expect(s.nodes.some((n) => n.id === `card:${APPROVAL}`)).toBe(false);
    expect(s.stats.pendingCards).toBe(0);
    expect((await post('/studio-api/approvals/' + CID + '/approve', {})).status).toBe(403);
  });
  it('approve and reject go to Paperclip with the note', async () => {
    expect((await post(`/studio-api/approvals/${APPROVAL}/approve`, { note: 'ok go' })).status).toBe(200);
    expect(calls.find((x) => x.route === `/approvals/${APPROVAL}/approve`)!.body).toEqual({ decisionNote: 'ok go' });
    expect((await post(`/studio-api/approvals/${APPROVAL}/reject`, {})).status).toBe(200);
    expect((await post(`/studio-api/approvals/not-a-uuid/approve`, {})).status).toBe(404);
  });
  it('stores a project brief and intent in the paused copy and rejects stale grants', async () => {
    const project = 'sandbox';
    const input = { brief: 'Build a puzzle game', gdd: 'Two turns', reference: 'Daylight' };
    expect((await post('/studio-api/flow/brief', { project, ...input })).status).toBe(200);
    expect(await (await fetch(c.origin + '/studio-api/flow/brief?project=sandbox')).json()).toEqual(input);
    expect((await post('/studio-api/flow/intent', { project, text: 'Add hints' })).status).toBe(200);
    expect((await post('/studio-api/flow/grant', { project, key: 'invalid' })).status).toBeGreaterThanOrEqual(400);
    const s = await (await fetch(c.origin + '/studio-api/snapshot?project=sandbox')).json();
    expect(s).toMatchObject({ flow: { running: false, ready: true, pendingCount: 1, chat: [{ who: 'Client', text: 'Add hints', pending:true }] } });
    expect(calls.some((x) => x.method === 'POST' && x.route.endsWith('/issues'))).toBe(false);
  }, 15000);
  it('applies a cross-provider CTO route with fallback and rejects mismatched models', async () => {
    const original = path.join(configDir, 'projects', 'sandbox.yaml');
    const before = readFileSync(original, 'utf8');
    const cto = { account: 'antigravity-main', model: 'gemini-4-hydrogen-high', effort: 'high', mode: 'active',
      fallback: { account: 'codex-main', model: 'gpt-5.6-luna', effort: 'low' } };
    const edit = { op: 'project-routes', project: 'sandbox', routes: { cto } };
    expect((await post('/studio-api/config', { edit })).status).toBe(200);
    const file = path.join(tmp, 'projects/_flows/sandbox/runtime.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).routes.cto).toMatchObject(cto);
    expect(readFileSync(original, 'utf8')).toBe(before);
    cto.model = 'gpt-5.6-luna';
    expect((await post('/studio-api/config', { edit })).status).toBe(422);
    expect(JSON.parse(readFileSync(file, 'utf8')).routes.cto.model).toEqual('gemini-4-hydrogen-high');
  });
  it('applies an account-discovered model outside the preset list and rejects invalid fallback effort', async () => {
    const v = await (await fetch(c.origin + '/studio-api/accounts?refresh=1')).json() as { accounts: {id:string;catalog?:{models:{id:string}[]}}[] };
    expect(v.accounts.find((a) => a.id === 'codex-main')?.catalog?.models[0]?.id).toBe('gpt-6.3-astra');
    const cto = { account:'codex-main',model:'gpt-6.3-astra',effort:'xhigh',
      fallback:{account:'antigravity-main',model:'gemini-4-hydrogen-high',effort:'medium'} };
    const edit = {op:'project-routes',project:'sandbox',routes:{cto}};
    expect((await post('/studio-api/config',{edit})).status).toBe(200);
    const file = path.join(tmp, 'projects/_flows/sandbox/runtime.json');
    expect(JSON.parse(readFileSync(file,'utf8')).routes.cto).toMatchObject(cto);
    cto.fallback.effort='max';
    expect((await post('/studio-api/config',{edit})).status).toBe(422);
    cto.fallback.effort='medium'; cto.model='gpt-5.6-luna';
    expect((await post('/studio-api/config',{edit})).status).toBe(422);
    expect((await fetch(c.origin + '/studio-api/accounts')).status).toBe(200);
  });
  it('the SSE stream sends a snapshot first', async () => {
    const ctl = new AbortController();
    const r = await fetch(c.origin + '/studio-api/stream?project=demo', { signal: ctl.signal });
    const reader = r.body!.getReader();
    const { value } = await reader.read();
    ctl.abort();
    expect(new TextDecoder().decode(value)).toMatch(/^event: snapshot\ndata: \{/);
  });
  it('stores an API key only for a secretRef named by an api_key account, creating then rotating, never echoing it', async () => {
    const KEY = 'sk-test-abcdefghijklmnop';
    expect((await post('/studio-api/secrets', { name: 'SOME_OTHER_SECRET', value: KEY })).status).toBe(422);
    expect((await post('/studio-api/secrets', { name: 'DEMO_ANTHROPIC_KEY', value: 'short' })).status).toBe(422);
    const r1 = await post('/studio-api/secrets', { name: 'DEMO_ANTHROPIC_KEY', value: KEY });
    const t1 = await r1.text();
    expect(r1.status).toBe(200); expect(t1).not.toContain(KEY); expect(JSON.parse(t1)).toMatchObject({ ok: true, replaced: false });
    expect(calls.find((x) => x.method === 'POST' && x.route === `/companies/${CID}/secrets`)!.body).toMatchObject({ name: 'DEMO_ANTHROPIC_KEY', value: KEY });
    const r2 = await post('/studio-api/secrets', { name: 'DEMO_ANTHROPIC_KEY', value: KEY + '2' });
    expect(JSON.parse(await r2.text())).toMatchObject({ replaced: true });
    expect(calls.some((x) => x.route === '/secrets/s1/rotate')).toBe(true);
  });
  it('config edits are validated: bad edit is 422 and the file is untouched; good edit is written', async () => {
    const f = path.join(configDir, 'projects', 'sandbox.yaml');
    const before = readFileSync(f, 'utf8');
    const bad = await post('/studio-api/config', { edit: { op: 'project-account', project: 'sandbox', key: 'claude', account: 'codex-main' } });
    expect(bad.status).toBe(422);
    expect(readFileSync(f, 'utf8')).toBe(before);
    const good = await post('/studio-api/config', { edit: { op: 'project-account', project: 'sandbox', key: 'claude:claude-opus-5-5', account: 'claude-api-demo' } });
    expect(good.status).toBe(200);
    expect(readFileSync(f, 'utf8')).toBe(before);
    expect(readFileSync(path.resolve(tmp,'projects/_flows/sandbox/config/projects/sandbox.yaml'), 'utf8')).toMatch(/claude:claude-opus-5-5: claude-api-demo/);
  });
  it('accounts view lists every account with where it lives and who uses it', async () => {
    const v = await (await fetch(c.origin + '/studio-api/accounts')).json() as { accounts: { id: string; where: string }[]; projects: { id: string }[]; homeBase: string };
    expect(v.accounts.map((a) => a.id)).toEqual(expect.arrayContaining(['claude-main', 'codex-main', 'antigravity-main']));
    expect(v.projects.map((p) => p.id)).toEqual(expect.arrayContaining(['demo', 'sandbox']));
    expect(v.homeBase).toBe('${DATA}\\accounts');
  });
  it('apply is only for known projects', async () => {
    expect(await (await post('/studio-api/apply', { project: 'demo' })).json()).toMatchObject({ ok: true, summary: 'applied demo' });
    expect((await post('/studio-api/apply', { project: 'nope' })).status).toBe(422);
  });
});

describe('one port: Paperclip is proxied, the console lives under /studio', () => {
  it('serves the console under /studio/ and everything else from Paperclip, including its /api', async () => {
    const up = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'x-frame-options': 'DENY' }); res.end(`paperclip saw ${req.method} ${req.url} host=${req.headers.host}`); });
    await new Promise<void>((r) => up.listen(0, '127.0.0.1', r));
    const upPort = (up.address() as { port: number }).port;
    const front = await startConsole({ api, configDir, homeDir: 'C:\\Users\\QuyetNV', loginStates: async () => ({}), applyToAgents: async () => '', paperclipOrigin: `http://127.0.0.1:${upPort}` }, { port: 0, pollMs: 50 });
    try {
      expect(await (await fetch(front.origin + '/')).text()).toBe(`paperclip saw GET / host=127.0.0.1:${upPort}`);
      const t = await fetch(front.origin + '/api/companies/x/issues?limit=3');
      expect(await t.text()).toContain('GET /api/companies/x/issues?limit=3');
      expect(t.headers.get('x-frame-options')).toBeNull(); // so the console can show it in a tab
      expect(await (await fetch(front.origin + '/studio/')).text()).toContain('<title>AI Studio</title>');
      expect((await fetch(front.origin + '/studio-api/snapshot')).status).toBe(200);
    } finally { await front.close(); await new Promise<void>((r) => up.close(() => r())); }
  });
  it('a bad Host header is refused before anything is proxied', async () => {
    const status = await new Promise<number>((resolve) => { const req = http.request({ host: '127.0.0.1', port: c.port, path: '/', headers: { host: 'evil.example' } }, (r) => resolve(r.statusCode ?? 0)); req.end(); });
    expect(status).toBe(403);
  });
});

describe('sign-in', () => {
  it('blocks everything until signed in, lets the first visitor create the owner, and keeps viewers read-only', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'auth-'));
    const s = await startConsole({ api, configDir, homeDir: 'C:\\Users\\QuyetNV', loginStates: async () => ({}), applyToAgents: async () => '', dataDir }, { port: 0, pollMs: 50 });
    const json = { 'content-type': 'application/json', origin: s.origin };
    try {
      const page = await fetch(s.origin + '/studio/', { redirect: 'manual' });
      expect(page.status).toBe(302); expect(page.headers.get('location')).toBe('/studio/login');
      expect((await fetch(s.origin + '/studio-api/accounts')).status).toBe(401);
      expect((await (await fetch(s.origin + '/studio-api/auth/state')).json() as { needsSetup: boolean }).needsSetup).toBe(true);
      expect((await fetch(s.origin + '/studio-api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"boss","password":"longpassword"}' })).status).toBe(403); // no Origin
      const r = await fetch(s.origin + '/studio-api/auth/setup', { method: 'POST', headers: json, body: '{"name":"boss","password":"longpassword"}' });
      expect(r.status).toBe(200);
      const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
      expect((await fetch(s.origin + '/studio-api/accounts', { headers: { cookie } })).status).toBe(200);
      const html = await (await fetch(s.origin + '/studio/', { headers: { cookie } })).text();
      const token = /name="console-token" content="([0-9a-f]+)"/.exec(html)![1]!;
      const add = await fetch(s.origin + '/studio-api/users', { method: 'POST', headers: { ...json, cookie, 'x-console-token': token }, body: '{"name":"viewer1","password":"viewerpass1","role":"viewer"}' });
      expect(add.status).toBe(200);
      const v = await fetch(s.origin + '/studio-api/auth/login', { method: 'POST', headers: json, body: '{"name":"viewer1","password":"viewerpass1"}' });
      const vc = (v.headers.get('set-cookie') ?? '').split(';')[0]!;
      expect((await fetch(s.origin + '/studio-api/accounts', { headers: { cookie: vc } })).status).toBe(200);
      expect((await fetch(s.origin + '/studio-api/apply', { method: 'POST', headers: { ...json, cookie: vc, 'x-console-token': token }, body: '{"project":"demo"}' })).status).toBe(403);
    } finally { await s.close(); rmSync(dataDir, { recursive: true, force: true }); }
  });
});
