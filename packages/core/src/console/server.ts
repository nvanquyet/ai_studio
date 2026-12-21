import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect as netConnect } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadRoutines } from '../loader.js';
import type { LoginState } from '../accountsStatus.js';
import { asList, PaperclipHttpError, type PaperclipApi } from '../paperclip/client.js';
import { applyConfigEdit, diskIo, type ConfigEdit } from './configEdit.js';
import { buildSnapshot, type RawActivity, type RawAgent, type RawApproval, type RawIssue, type RawRoutine, type RawRun, type Snapshot } from './model.js';
import type { CatalogReader } from './modelCatalog.js';
import { buildAccountsView } from './accountsView.js';
import { readdirSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { ADAPTER_OF_PROVIDER, LOGIN } from '../accountsStatus.js';
import { pathVarsFor, saveRoot } from '../paths.js';
import { quotaReader } from './quota.js';
import { agency } from './agency.js';
import { worktrees } from '../agency/workspace.js';
import { instance, stateOf } from '../agency/state.js';
import { createAuth } from './auth.js';
import { ENGINES, attachProject, createProjectFiles, inspectRepo, type AttachProjectSpec, type NewProjectSpec, type ProjectFilesContext } from './newProject.js';
import { usageView } from './features.js';
import { HOME_ENV, defaultSessionDir, isDefaultSession } from '../accounts.js';
import { setupProject } from '../seed/projectSetup.js';
import { checkInput } from '../agency/inputCheck.js';
import { initLayout, UNITY_PACKAGES, type LayoutInitSpec } from '../studioLayout/scaffold.js';
import { MCP_PRESETS, mcpStatus, startMcp } from '../studioLayout/mcp.js';
import { installedEditors, setupUnity } from '../studioLayout/unity.js';
import { LAYOUT_GUIDE, layoutPaths, reportsDirOf } from '../layout.js';
import { HUB_PORT, folderGuide, gameSummary, listGames, markerOf, openGameConsole, readReportFile, reportFiles, setupSteps } from './games.js';
import { documentText, listDir, saveUpload } from './files.js';
import { addGameImports } from '../studioLayout/scaffold.js';
import { randomUUID } from 'node:crypto';
import { studioDataFor } from '../ops/studioData.js';
import { seedProjectRoutines } from '../routines/routines.js';
import { exportAudit, auditFile, auditStatus, listBackups, runBackup } from '../ops/jobs.js';
import { COMPANY_REPORT, readReport, recordChange, type ChangeEntry } from '../ops/changeReport.js';
import { costsView, forecastView, hostJobsStatus, orgView, projectsView, resolveWorktreeFile, scanProjectSecrets, securityView, skillsView, tasksList, taskDetail, agentHistory, type FeatureCtx } from './features.js';

export interface ConsoleDeps {
  api: PaperclipApi;
  configDir: string;
  /** the user's home directory (default session folders of the CLIs are offered from it) */
  homeDir: string;
  /** current login state of every account; may be slow, the console caches it */
  modelCatalogs?: CatalogReader;
  loginStates: (secretNames: ReadonlySet<string>) => Promise<Record<string, LoginState>>;
  /** push the (new) account env to the project's agents. Returns a short human summary. */
  applyToAgents: (projectId: string) => Promise<string>;
  now?: () => Date;
  /** where Paperclip listens (default http://127.0.0.1:3100); proxied under the console's own port */
  paperclipOrigin?: string;
  /** where users.json lives; when set the console requires a signed-in user (owner or viewer). Omitted = open (tests, loopback tools). */
  dataDir?: string;
  /** Game console: this console shows and runs this one project (a studio-layout game). Omitted = the hub (lists the games). */
  game?: string;
}

export interface ConsoleOptions { host?: string; port?: number; pollMs?: number; loginTtlMs?: number }
export interface ConsoleHandle { server: Server; token: string; origin: string; close(): Promise<void>; port: number }

// web/ = the previous multi-project console, kept as a fallback at /studio/legacy/. web-app/ = the current console (built from packages/console-ui).
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'web');
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'web-app');
const APP_MIME: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const MAX_BODY = 4 * 1024 * 1024;

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/**
 * The studio console: a small local web server in front of Paperclip. Everything it can do to the company goes through here:
 * show the live graph, decide CTO cards, edit accounts, store API keys. Bound to loopback; every write needs the per-run token
 * that only the page it serves can read, and a same-origin Origin header (so another web page cannot drive it).
 */
export async function startConsole(deps: ConsoleDeps, opts: ConsoleOptions = {}): Promise<ConsoleHandle> {
  const host = opts.host ?? '127.0.0.1';
  const token = randomBytes(24).toString('hex');
  const now = deps.now ?? (() => new Date());
  const pollMs = opts.pollMs ?? 2000;
  const loginTtl = opts.loginTtlMs ?? 60_000;

  /** Read fresh each time: the attach flow can add a workspace root while the console runs. */
  const vars = () => pathVarsFor(deps.configDir);
  const auth = deps.dataDir ? createAuth(deps.dataDir) : null;
  let port = opts.port ?? 3200;
  let allowedHosts = new Set<string>();

  const config = () => {
    const c = loadConfig(deps.configDir, (d) => readdirSync(d), deps.homeDir);
    const all = { ...c, routines: loadRoutines(deps.configDir, c.studio) };
    // A game console sees its own game only.
    return deps.game ? { ...all, projects: c.projects.filter((p) => p.id === deps.game), projectErrors: c.projectErrors.filter((e) => e.id === deps.game) } : all;
  };
  /** All projects, also in a game console (the hub list and port assignment need them). */
  const allProjects = () => loadConfig(deps.configDir, (d) => readdirSync(d), deps.homeDir).projects;

  // The studio's runtime data (reports, audit, backups, host-job secrets) lives under ${DATA}; older sibling folders are moved there once.
  const { vars: { DATA: dataDir }, dirs } = studioDataFor(deps.configDir);
  const aiStudio = path.resolve(deps.configDir, '..');
  const instanceDir = process.env.PAPERCLIP_INSTANCE_DIR ?? path.join(deps.homeDir, '.paperclip', 'instances', 'default');
  const ACTOR = 'Client';

  // ---- Paperclip data ----
  let companyId: string | null = null;
  async function company(): Promise<string> {
    if (companyId) return companyId;
    const { studio } = config();
    const c = asList<{ id: string; name: string }>(await deps.api.request('GET', '/companies'), 'companies').find((x) => x.name === studio.company.name);
    if (!c) throw new Error(`company "${studio.company.name}" not found in Paperclip; run seed first`);
    return (companyId = c.id);
  }
  const list = async <T>(route: string, key?: string): Promise<T[]> => { try { return asList<T>(await deps.api.request('GET', route), key); } catch { return []; } };

  // Long host jobs (Unity project creation takes minutes): started by POST, polled by GET /api/jobs/<id>.
  const jobs = new Map<string, { id: string; kind: string; project: string; done: boolean; ok: boolean | null; lines: string[]; report: string; at: string }>();
  const startJob = (kind: string, project: string, work: (line: (l: string) => void) => Promise<{ ok: boolean; report: string }>) => {
    const running = [...jobs.values()].find((j) => !j.done && j.project === project);
    if (running) return running;
    const job = { id: randomUUID(), kind, project, done: false, ok: null as boolean | null, lines: [] as string[], report: '', at: new Date().toISOString() };
    jobs.set(job.id, job);
    const line = (l: string) => { job.lines.push(l); if (job.lines.length > 400) job.lines.splice(0, job.lines.length - 400); };
    work(line).then((r) => { job.ok = r.ok; job.report = r.report; }, (e) => { job.ok = false; line('FAILED: ' + (e instanceof Error ? e.message : String(e))); })
      .finally(() => { job.done = true; note([project], { area: 'project', action: kind + (job.ok ? ' done' : ' failed'), details: job.lines.slice(-8) }); });
    return job;
  };

  const lastChecks = new Map<string, { ok: boolean; at: string }>();
  let cookieName = 'studio_sid';

  const balances = quotaReader();
  const flow = agency(deps, config, company, () => refreshLogin());
  async function collect(projectId: string | null): Promise<Snapshot & { error?: string; flow?: unknown; usage?: unknown; balances?: unknown }> {
    const cfg = config();
    const project = cfg.projects.find((p) => p.id === projectId) ?? cfg.projects[0] ?? null;
    let cid: string;
    try { cid = await company(); } catch (e) {
      return { ...buildSnapshot({ studio: cfg.studio, projects: cfg.projects, project, agents: [], issues: [], approvals: [], routines: [], runs: [], activity: [], now: now() }), error: e instanceof Error ? e.message : String(e) };
    }
    const [agents, issues, approvals, routines, runs, activity, pcProjects, usage] = await Promise.all([
      list<RawAgent>(`/companies/${cid}/agents`, 'agents'), list<RawIssue>(`/companies/${cid}/issues?limit=500`, 'issues'),
      list<RawApproval>(`/companies/${cid}/approvals`, 'approvals'), list<RawRoutine>(`/companies/${cid}/routines`, 'routines'),
      list<RawRun>(`/companies/${cid}/live-runs`, 'runs'), list<RawActivity>(`/companies/${cid}/activity?limit=12`, 'activity'),
      list<{ id: string; name: string }>(`/companies/${cid}/projects`, 'projects'),
      usageView({ ...cfg, api: deps.api, companyId: cid, vars: vars(), aiStudio, instanceDir, now: now() }, project?.id),
    ]);
    const pc = pcProjects.find((p) => p.name === project?.name);
    const scoped = pc ? issues.filter((i) => i.projectId === pc.id) : [];
    const ids = new Set([...scoped.map((i) => i.id), ...agents.filter((a) => a.metadata?.studio?.project === project?.id).map((a) => a.id)]);
    const snapshot = buildSnapshot({ studio: cfg.studio, projects: cfg.projects, project, agents, issues: scoped,
      approvals: approvals.filter((a) => ['paid','publish','paid-credits','store-publish'].includes(String(a.payload?.kind)) &&
        (ids.has(String(a.payload?.issueId)) || a.payload?.projectId === pc?.id && !!pc)), routines, runs,
      activity: activity.filter((a) => ids.has(String((a as RawActivity & {entityId?: string}).entityId)) || (!!pc && a.details?.projectId === pc.id)),
      paperclipProjectId: pc?.id ?? null, now: now() });
    return { ...snapshot, flow: project ? flow.status(cfg, project, scoped) : null, usage, balances: deps.dataDir ? balances(cfg.accounts) : {} };
  }

  const projectCtx = (): ProjectFilesContext => {
    const v = vars();
    return { configDir: deps.configDir, studio: config().studio, vars: v, saveRoot: (name, dir) => pathVarsFor(deps.configDir, process.env, saveRoot(v.DATA, name, dir)) };
  };

  async function fctx(): Promise<FeatureCtx> {
    const c = config();
    return { api: deps.api, studio: c.studio, rules: c.rules, accounts: c.accounts, projects: c.projects, aiStudio, instanceDir, vars: vars(), companyId: await company(), now: now() };
  }
  /** Write an entry to each project's report (or the company report when none). Never throws: a report problem must not undo the action. */
  const note = (projects: readonly string[], e: Omit<ChangeEntry, 'at' | 'actor'> & { actor?: string }) => {
    try { for (const p of projects.length ? projects : [COMPANY_REPORT]) recordChange(dataDir, p === COMPANY_REPORT ? null : p, { at: now(), actor: ACTOR, ...e }); } catch { /* keep going */ }
  };
  const projectOfIssue = async (issueId: string | null | undefined): Promise<string[]> => {
    if (!issueId) return [];
    try {
      const i = await deps.api.request<{ projectId?: string | null }>('GET', `/issues/${issueId}`);
      const cid = await company();
      const pc = (await list<{ id: string; name: string }>(`/companies/${cid}/projects`, 'projects')).find((x) => x.id === i.projectId);
      const p = config().projects.find((x) => x.name === pc?.name);
      return p ? [p.id] : [];
    } catch { return []; }
  };

  // ---- login state cache (the claude CLI check takes seconds) ----
  let loginCache: { at: number; value: Record<string, LoginState> } | null = null;
  let loginInFlight: Promise<void> | null = null;
  async function secretNames(): Promise<Set<string>> {
    try { return new Set((await list<{ name: string }>(`/companies/${await company()}/secrets`, 'secrets')).map((s) => s.name)); } catch { return new Set(); }
  }
  async function refreshLogin(force = false): Promise<Record<string, LoginState>> {
    if (!force && loginCache && Date.now() - loginCache.at < loginTtl) return loginCache.value;
    if (!loginInFlight) loginInFlight = (async () => { loginCache = { at: Date.now(), value: await deps.loginStates(await secretNames()) }; })().finally(() => { loginInFlight = null; });
    await loginInFlight;
    return loginCache!.value;
  }

  // ---- HTTP plumbing ----
  /**
   * A request the studio refuses (read-only project, not a git repo, path guard, unknown department...) is the caller's problem: 422 with the
   * reason. A failure of Paperclip itself is re-thrown so the outer handler answers 502.
   */
  const refused = (res: ServerResponse, e: unknown) => {
    if (e instanceof PaperclipHttpError) throw e;
    return send(res, 422, { error: e instanceof Error ? e.message : String(e) });
  };
  const send = (res: ServerResponse, code: number, body: unknown, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, {
      'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) => new Promise<unknown>((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('invalid JSON')); } });
    req.on('error', reject);
  });

  const hostOk = (req: IncomingMessage) => allowedHosts.has((req.headers.host ?? '').toLowerCase());
  const writeOk = (req: IncomingMessage) => {
    const origin = String(req.headers.origin ?? '');
    return allowedOrigins().has(origin) && safeEq(String(req.headers['x-console-token'] ?? ''), token);
  };
  const allowedOrigins = () => new Set([...allowedHosts].map((h) => `http://${h}`));

  // ---- live stream: one poller shared by all browsers ----
  const clients = new Set<{ res: ServerResponse; project: string | null; last: string }>();
  let timer: NodeJS.Timeout | null = null;
  async function tick() {
    const byProject = new Map<string | null, string>();
    for (const c of clients) {
      if (!byProject.has(c.project)) { try { byProject.set(c.project, JSON.stringify(await collect(c.project))); } catch (e) { byProject.set(c.project, JSON.stringify({ error: String(e) })); } }
      const body = byProject.get(c.project)!;
      const sig = createHash('sha1').update(body.replace(/"at":"[^"]*"/, '')).digest('hex');
      if (sig !== c.last) { c.last = sig; c.res.write(`event: snapshot\ndata: ${body}\n\n`); } else c.res.write(': keepalive\n\n');
    }
  }
  let polling = false;
  const ensureTimer = () => { if (!timer) timer = setInterval(() => {
    if (polling) return;
    polling = true;
    void tick().finally(() => { polling = false; });
  }, pollMs); };

  const html = () => readFileSync(path.join(WEB, 'index.html'), 'utf8').replace('__CONSOLE_TOKEN__', token);
  const appBuilt = () => existsSync(path.join(APP, 'index.html'));
  const appHtml = () => readFileSync(path.join(APP, 'index.html'), 'utf8').replace('__CONSOLE_TOKEN__', token).replace('__CONSOLE_MODE__', deps.game ? 'game' : 'hub');
  const appAsset = (res: ServerResponse, rel: string) => {
    const abs = path.resolve(APP, rel); const back = path.relative(APP, abs);
    if (back.startsWith('..') || path.isAbsolute(back) || !existsSync(abs)) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': APP_MIME[path.extname(abs)] ?? 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
    return void res.end(readFileSync(abs));
  };
  const STATIC: Record<string, string> = { '/workspace.js': 'text/javascript; charset=utf-8', '/app.js': 'text/javascript; charset=utf-8', '/style.css': 'text/css; charset=utf-8', '/render.js': 'text/javascript; charset=utf-8', '/accounts.js': 'text/javascript; charset=utf-8', '/dom.js': 'text/javascript; charset=utf-8', '/tabs.js': 'text/javascript; charset=utf-8', '/viewers.js': 'text/javascript; charset=utf-8', '/pages.js': 'text/javascript; charset=utf-8', '/layout.js': 'text/javascript; charset=utf-8', '/shell.css': 'text/css; charset=utf-8', '/login.js': 'text/javascript; charset=utf-8' };

  // ---- one web, one port: everything that is not the console is Paperclip's own UI/API, proxied from here ----
  // Console: pages under /studio/, its API under /studio-api/. Paperclip: every other path (its UI at "/", its API at "/api", its WebSocket).
  const upstream = new URL(deps.paperclipOrigin ?? 'http://127.0.0.1:3100');
  const upstreamHeaders = (req: IncomingMessage) => {
    const h: Record<string, string | string[] | undefined> = { ...req.headers, host: upstream.host };
    if (typeof h.origin === 'string') h.origin = upstream.origin;
    if (typeof h.referer === 'string') h.referer = h.referer.replace(/^https?:\/\/[^/]+/, upstream.origin);
    return h;
  };
  function proxy(req: IncomingMessage, res: ServerResponse) {
    const pr = httpRequest({ hostname: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: upstreamHeaders(req) as never }, (r) => {
      const h = { ...r.headers }; delete h['x-frame-options'];
      if (typeof h['content-security-policy'] === 'string') h['content-security-policy'] = h['content-security-policy'].replace(/frame-ancestors[^;]*/i, "frame-ancestors 'self'");
      res.writeHead(r.statusCode ?? 502, h); r.pipe(res);
    });
    pr.on('error', () => { if (!res.headersSent) send(res, 502, { error: `Paperclip is not reachable at ${upstream.origin}` }); else res.destroy(); });
    req.pipe(pr);
  }

  const server = createServer(async (req, res) => {
    try {
      if (!hostOk(req)) return send(res, 403, { error: 'host not allowed' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      let p = url.pathname;
      const cookie = Object.fromEntries(String(req.headers.cookie ?? '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
      // Cookies are per host, not per port: each console (hub, every game) has its own cookie name.
      const sidOf = () => cookie[cookieName];
      const me = auth ? auth.who(sidOf()) : { name: 'local', role: 'owner' as const, createdAt: '' };
      const setCookie = (sid: string | null) => `${cookieName}=${sid ?? ''}; Path=/; HttpOnly; SameSite=Strict${sid ? '; Max-Age=43200' : '; Max-Age=0'}`;
      if (req.method === 'GET' && p.startsWith('/studio/assets/') && appBuilt()) return appAsset(res, p.slice('/studio/'.length));
      if (auth) {
        if (p === '/studio/login') return send(res, 200, appBuilt() ? appHtml() : readFileSync(path.join(WEB, 'login.html'), 'utf8'), 'text/html; charset=utf-8');
        if (p === '/studio/legacy/login') return send(res, 200, readFileSync(path.join(WEB, 'login.html'), 'utf8'), 'text/html; charset=utf-8');
        if (['/studio/legacy/style.css', '/studio/legacy/shell.css', '/studio/legacy/login.js', '/studio/legacy/dom.js'].includes(p)) { /* public assets of the legacy login page */ }
        else if (p.startsWith('/studio-api/auth/')) {
          const a = p.slice('/studio-api/auth/'.length);
          if (a === 'state') return send(res, 200, { needsSetup: auth.needsSetup(), user: me });
          if (req.method !== 'POST' || !allowedOrigins().has(String(req.headers.origin ?? ''))) return send(res, 403, { error: 'same-origin POST required' });
          const b = (await readBody(req)) as Record<string, string>;
          const ip = req.socket.remoteAddress ?? '';
          try {
            if (a === 'setup') { const r = auth.setup(String(b.name ?? ''), String(b.password ?? '')); res.setHeader('set-cookie', setCookie(r.sid)); return send(res, 200, { ok: true, user: r.user }); }
            if (a === 'login') { const r = auth.login(String(b.name ?? ''), String(b.password ?? ''), ip); if (!r) return send(res, 401, { error: 'Wrong user name or password.' }); res.setHeader('set-cookie', setCookie(r.sid)); return send(res, 200, { ok: true, user: r.user }); }
            if (a === 'logout') { auth.logout(sidOf()); res.setHeader('set-cookie', setCookie(null)); return send(res, 200, { ok: true }); }
          } catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
          return send(res, 404, { error: 'unknown' });
        } else if (!me) {
          const wantsPage = req.method === 'GET' && (p === '/' || p === '/studio/' || String(req.headers.accept ?? '').includes('text/html'));
          if (wantsPage) { res.writeHead(302, { location: p.startsWith('/studio/legacy') ? '/studio/legacy/login' : '/studio/login' }); return void res.end(); }
          return send(res, 401, { error: 'sign in first' });
        } else if (me.role === 'viewer' && req.method !== 'GET' && req.method !== 'HEAD') return send(res, 403, { error: 'viewers cannot change anything' });
      }
      if (auth && p === '/' && req.method === 'GET' && !url.searchParams.has('paperclip')) {
        res.writeHead(302, { location: '/studio/' + url.search }); return void res.end();
      }
      if (p.startsWith('/studio-api/')) p = '/api/' + p.slice('/studio-api/'.length);
      else if (p === '/studio') { res.writeHead(302, { location: '/studio/' }); return void res.end(); }
      else if (p === '/studio/legacy') { res.writeHead(302, { location: '/studio/legacy/' }); return void res.end(); }
      else if (p === '/studio/') p = '/';
      else if (p.startsWith('/studio/')) p = p.slice('/studio'.length);
      else return proxy(req, res);
      if (req.method === 'GET') {
        if (p === '/') return send(res, 200, appBuilt() ? appHtml() : html(), 'text/html; charset=utf-8');
        if (p === '/legacy/') return send(res, 200, html(), 'text/html; charset=utf-8');
        if (p.startsWith('/legacy/') && STATIC[p.slice('/legacy'.length)]) return send(res, 200, readFileSync(path.join(WEB, p.slice('/legacy/'.length)), 'utf8'), STATIC[p.slice('/legacy'.length)]);
        if (STATIC[p]) return send(res, 200, readFileSync(path.join(WEB, p.slice(1)), 'utf8'), STATIC[p]);
        if (p === '/api/app') {
          const game = deps.game ? config().projects.find((x) => x.id === deps.game) ?? null : null;
          return send(res, 200, { mode: deps.game ? 'game' : 'hub', me, port, hubUrl: `http://127.0.0.1:${HUB_PORT}/studio/`,
            game: game ? { id: game.id, name: game.name, root: game.layout?.root ?? null, repo: game.repo, engine: game.engine, engineVersion: game.engineVersion ?? null, baseBranch: game.baseBranch, layout: game.layout ? layoutPaths(game.layout) : null } : null });
        }
        if (p === '/api/games') {
          const all = allProjects();
          const games = await listGames(all);
          return send(res, 200, { games: games.map((g) => ({ ...g, flow: gameSummary(all.find((x) => x.id === g.id)!, vars()) })), legacy: all.filter((x) => !x.layout).map((x) => ({ id: x.id, name: x.name, repo: x.repo })) });
        }
        if (p === '/api/fs/list') {
          // The user's own disk (console bound to 127.0.0.1): folder names, plus files with the asked extensions.
          const exts = (url.searchParams.get('ext') ?? '').split(',').map((x) => x.trim()).filter((x) => /^\.[a-z0-9]{1,14}$/i.test(x));
          try { return send(res, 200, listDir(url.searchParams.get('path') || null, exts, Object.entries(vars().roots).map(([label, dir]) => ({ label, path: dir })))); }
          catch (e) { return send(res, 404, { error: e instanceof Error ? e.message : String(e) }); }
        }
        if (p === '/api/game/setup') {
          const game = config().projects.find((x) => x.id === (deps.game ?? url.searchParams.get('project')));
          if (!game?.layout) return send(res, 404, { error: 'not a studio-layout game' });
          const last = lastChecks.get(game.id) ?? null;
          return send(res, 200, { steps: setupSteps(game, flow.brief(game), await mcpStatus(game.mcp), last), brief: flow.brief(game), guide: folderGuide(), editors: installedEditors(), imports: markerOf(game.layout.root)?.imports ?? [] });
        }
        if (p === '/api/reports') {
          const game = config().projects.find((x) => x.id === (deps.game ?? url.searchParams.get('project')));
          if (!game) return send(res, 404, { error: 'unknown project' });
          const dir = reportsDirOf(game) ?? path.join(dataDir, 'reports', game.id);
          const file = url.searchParams.get('file');
          try { return file ? send(res, 200, { file, text: readReportFile(dir, file) }) : send(res, 200, { dir, files: reportFiles(dir) }); }
          catch (e) { return send(res, 404, { error: e instanceof Error ? e.message : String(e) }); }
        }
        if (p === '/api/flow/brief') {
          const project = config().projects.find((x) => x.id === url.searchParams.get('project'));
          if (!project) return send(res, 404, { error: 'unknown project' });
          return send(res, 200, flow.brief(project));
        }
        if (p === '/api/snapshot') return send(res, 200, await collect(url.searchParams.get('project')));
        if (p === '/api/stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-content-type-options': 'nosniff' });
          const client = { res, project: url.searchParams.get('project'), last: '' };
          clients.add(client); ensureTimer();
          res.write(`event: snapshot\ndata: ${JSON.stringify(await collect(client.project))}\n\n`);
          req.on('close', () => { clients.delete(client); if (clients.size === 0 && timer) { clearInterval(timer); timer = null; } });
          return;
        }
        if (p === '/api/agent-history') return send(res, 200, await agentHistory(await fctx(), url.searchParams.get('project'), url.searchParams.get('agent') ?? ''));
        if (p === '/api/tasks') return send(res, 200, await tasksList(await fctx(), url.searchParams.get('project')));
        let g = /^\/api\/tasks\/([A-Za-z0-9-]{3,40})$/.exec(p);
        if (g) return send(res, 200, await taskDetail(await fctx(), url.searchParams.get('project'), g[1]!));
        if (p === '/api/task-file') {
          const f = await fctx(); const ref = url.searchParams.get('issue') ?? '';
          const issue = await deps.api.request<{ id: string; projectId: string; currentExecutionWorkspace?: {cwd: string} }>('GET', '/issues/' + encodeURIComponent(ref));
          const project = f.projects.find((x) => x.id === url.searchParams.get('project'));
          const pc = (await list<{id: string; name: string}>('/companies/' + f.companyId + '/projects','projects')).find((x) => x.name === project?.name);
          if (!project || !pc || pc.id !== issue.projectId) return send(res, 404, { error: 'unknown issue' });
          const e = stateOf(instance(vars(), project)).tasks[issue.id];
          const cwd = e?.cwd ?? issue.currentExecutionWorkspace?.cwd;
          if (!cwd) return send(res, 404, { error: 'task has no workspace' });
          if (!worktrees(project.repo).some((w) => !path.relative(w.cwd,cwd))) return send(res, 403, { error:'Unregistered workspace' });
          const rel = url.searchParams.get('path') ?? '';
          if (!path.relative(cwd,project.repo) && !e?.files?.includes(rel)) return send(res, 403, {error:'Unknown deliverable'});
          const file = resolveWorktreeFile(cwd, rel);
          res.writeHead(200, { 'content-type': file.mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" });
          return void res.end(readFileSync(file.abs));
        }
        if (p === '/api/me') return send(res, 200, { user: me, auth: !!auth });
        if (p === '/api/layout/options') return send(res, 200, { editors: installedEditors(), packages: UNITY_PACKAGES, mcp: MCP_PRESETS.map((m) => ({ id: m.id, label: m.label, note: m.note ?? '' })), roots: vars().roots, guide: LAYOUT_GUIDE });
        let j = /^\/api\/jobs\/([0-9a-f-]{36})$/.exec(p);
        if (j) { const job = jobs.get(j[1]!); return job ? send(res, 200, job) : send(res, 404, { error: 'unknown job' }); }
        j = /^\/api\/projects\/([a-z][a-z0-9-]{1,31})\/mcp$/.exec(p);
        if (j) {
          const proj = config().projects.find((x) => x.id === j![1]);
          if (!proj) return send(res, 404, { error: 'unknown project' });
          return send(res, 200, { servers: await mcpStatus(proj.mcp) });
        }
        if (p === '/api/users') return me?.role === 'owner' && auth ? send(res, 200, { users: auth.list() }) : send(res, 403, { error: 'owners only' });
        if (p === '/api/engines') return send(res, 200, { engines: ENGINES.map((e) => ({ ...e, testCommand: e.testCommand(e.versions[0] ?? '') })), profiles: Object.keys(config().studio.profiles), roots: { projects: vars().PROJECTS, ...vars().roots } });
        if (p === '/api/usage') return send(res, 200, await usageView(await fctx(), url.searchParams.get('project') ?? undefined));
        if (p === '/api/org') return send(res, 200, await orgView(await fctx(), url.searchParams.get('project')));
        if (p === '/api/forecast') return send(res, 200, await forecastView(await fctx(), url.searchParams.get('project')));
        if (p === '/api/security') return send(res, 200, await securityView(await fctx()));
        if (p === '/api/skills') return send(res, 200, skillsView(await fctx()));
        if (p === '/api/costs') return send(res, 200, await costsView(await fctx()));
        if (p === '/api/projects') {
          // Project files this machine cannot load (e.g. a ${ROOT:x} not declared in its data/roots.yaml) are listed with the reason, not hidden.
          const broken = config().projectErrors.map((e) => ({ id: e.id, name: e.id, broken: e.message, file: e.file }));
          return send(res, 200, [...(await projectsView(await fctx())), ...broken]);
        }
        if (p === '/api/ops') {
          const f = await fctx();
          return send(res, 200, { backups: listBackups(dirs.backups, now()), audit: auditStatus(auditFile(dataDir, f.studio.company.name)), hostJobs: hostJobsStatus(dataDir) });
        }
        if (p === '/api/report') {
          const id = url.searchParams.get('project') ?? '';
          if (id !== COMPANY_REPORT && !config().projects.some((x) => x.id === id)) return send(res, 404, { error: 'unknown project' });
          const report = readReport(dataDir, id);
          const proj = config().projects.find((x) => x.id === id);
          if (proj) report.text += '\n' + readReport(instance(vars(), proj), id).text;
          return send(res, 200, report);
        }
        if (p === '/api/accounts') {
          const cfg = config();
          const force = url.searchParams.get('refresh') === '1';
          const states = await refreshLogin(force);
          const catalogs = await deps.modelCatalogs?.(cfg.studio, cfg.accounts, states, force);
          return send(res, 200, { ...buildAccountsView(cfg.studio, cfg.accounts, cfg.projects, states, catalogs), homeBase: '${DATA}\\accounts' });
        }
        return send(res, 404, { error: 'not found' });
      }
      if (req.method === 'POST') {
        if (!writeOk(req)) return send(res, 403, { error: 'missing or wrong console token / origin' });
        if (p === '/api/upload') {
          // Drag and drop: the file body is streamed to ${DATA}/uploads (Unity packages can be gigabytes); answers its path on disk.
          try { return send(res, 200, await saveUpload(req, dataDir, url.searchParams.get('name') ?? '')); }
          catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
        }
        const body = (await readBody(req)) as Record<string, unknown>;
        if (p === '/api/layout/gdd-text') {
          try { const file = String(body.path ?? ''); return send(res, 200, { name: path.basename(file), text: await documentText(file) }); }
          catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
        }
        if (p === '/api/game/imports') {
          const game = config().projects.find((x) => x.id === (deps.game ?? body.project));
          if (!game?.layout) return send(res, 404, { error: 'not a studio-layout game' });
          try {
            const files = Array.isArray(body.files) ? body.files.map(String) : [];
            const list = addGameImports(game.layout.root, files);
            note([game.id], { area: 'project', action: `${files.length} Unity package(s) added for import`, details: files.map((f) => path.basename(f)) });
            return send(res, 200, { imports: list });
          } catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
        }

        if (p === '/api/flow/check') {
          const project = config().projects.find((x) => x.id === body.project);
          if (!project) return send(res, 422, { error: 'unknown project' });
          try { const r = await flow.check(project); lastChecks.set(project.id, { ok: r.ok, at: new Date().toISOString() }); return send(res, 200, r); } catch (error) { return refused(res, error); }
        }
        let og = /^\/api\/games\/([a-z][a-z0-9-]{1,31})\/open$/.exec(p);
        if (og) {
          if (deps.game) return send(res, 409, { error: 'open games from the hub' });
          const games = await listGames(allProjects());
          const g = games.find((x) => x.id === og![1]);
          if (!g) return send(res, 404, { error: 'unknown game' });
          if (!g.open) openGameConsole(path.resolve(deps.configDir, '..'), g.root, g.port);
          note([g.id], { area: 'project', action: g.open ? 'game console already open' : 'game console started on port ' + g.port });
          return send(res, 200, { url: g.url, started: !g.open });
        }
        if (p === '/api/layout/input-check') return send(res, 200, checkInput({ brief: String(body.brief ?? ''), gdd: String(body.gdd ?? '') }));
        if (p === '/api/layout/init') {
          // Step 1 of a studio-layout game: ROOT tree, Project repo (docs, design, skills, agents, MCP), config in ROOT/.studio, Paperclip project.
          let made; const steps: string[] = [];
          try {
            const v = vars();
            // GDD as a file (pdf, docx, md): its text becomes design/gdd/GDD.md, the original sits next to it.
            if (typeof body.gddFile === 'string' && body.gddFile) { body.gdd = await documentText(body.gddFile); body.gddSource = body.gddFile; }
            made = initLayout(body as unknown as LayoutInitSpec, { configDir: deps.configDir, studio: config().studio, vars: v, saveRoot: (name, dir) => pathVarsFor(deps.configDir, process.env, saveRoot(v.DATA, name, dir)) });
            steps.push(...made.lines);
          } catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
          try {
            const cfg2 = config();
            const proj = cfg2.projects.find((x) => x.id === made.id)!;
            if (body.brief || body.gdd) await flow.act(proj, 'brief', { brief: body.brief ?? '', gdd: body.gdd ?? '', reference: body.reference ?? '' });
            else flow.prepare(proj);
            steps.push(...(await setupProject(deps.api, cfg2.studio, proj, vars())));
            steps.push(await deps.applyToAgents(made.id));
          } catch (e) { steps.push('Paperclip step did not finish: ' + (e instanceof Error ? e.message : String(e)) + ' (the layout exists; press Apply on the project page to retry)'); }
          note([made.id], { area: 'project', action: 'studio layout created at ' + made.root, details: steps.slice(-12), design: { status: 'n/a', note: 'new game' } });
          return send(res, 200, { ok: true, id: made.id, root: made.root, steps, report: made.report });
        }
        let lm = /^\/api\/projects\/([a-z][a-z0-9-]{1,31})\/(unity|mcp\/start)$/.exec(p);
        if (lm) {
          const proj = config().projects.find((x) => x.id === lm![1]);
          if (!proj) return send(res, 404, { error: 'unknown project' });
          if (!proj.layout || proj.access !== 'write') return send(res, 422, { error: 'only writable studio-layout projects' });
          if (lm[2] === 'mcp/start') { const lines = startMcp(proj.mcp, proj.repo); note([proj.id], { area: 'project', action: 'MCP servers started', details: lines }); return send(res, 200, { lines }); }
          if (flow.isRunning(proj)) return send(res, 409, { error: 'Pause the flow before re-creating the Unity project' });
          const job = startJob('Unity project setup', proj.id, (line) => setupUnity(proj, { configDir: deps.configDir, dataDir, onLine: line }));
          return send(res, 202, { job: job.id, root: layoutPaths(proj.layout).root });
        }
        if (p.startsWith('/api/flow/')) {
          const project = config().projects.find((x) => x.id === body.project);
          if (!project) return send(res, 422, { error: 'unknown project' });
          const action = p.slice('/api/flow/'.length);
          try {
            await flow.act(project, action, body);
            note([project.id], { area: 'project', action: 'Client · ' + action });
            return send(res, 200, { ok: true });
          } catch (error) { return refused(res, error); }
        }
        let m = /^\/api\/approvals\/([0-9a-f-]{36})\/(approve|reject)$/.exec(p);
        if (m) {
          const note_ = typeof body.note === 'string' ? body.note.slice(0, 2000) : undefined;
          let projectIds: string[] = []; let what = m[1]!.slice(0, 8);
          const ap = await deps.api.request<{ payload?: { kind?: string; issueId?: string; issueIdentifier?: string; title?: string } }>('GET', `/approvals/${m[1]}`);
          if (!['paid','publish','paid-credits','store-publish'].includes(ap.payload?.kind ?? '')) return send(res, 403, { error: 'Internal decisions belong to the CTO Agent' });
          projectIds = await projectOfIssue(ap.payload?.issueId);
          what = ap.payload?.title ?? ap.payload?.issueIdentifier ?? what;
          const r = await deps.api.request('POST', `/approvals/${m[1]}/${m[2]}`, { decisionNote: note_ ?? null });
          note(projectIds, { area: 'approval', action: `Client ${m[2] === 'approve' ? 'approved' : 'declined'} ${what}`, details: note_ ? [note_] : [], design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, result: r });
        }
        m = /^\/api\/routines\/([0-9a-f-]{36})\/status$/.exec(p);
        if (m) {
          if (body.status !== 'active' && body.status !== 'paused') return send(res, 422, { error: 'status must be active or paused' });
          const rt = await deps.api.request<{ title?: string }>('GET', `/routines/${m[1]}`).catch(() => ({ title: '' }));
          await deps.api.request('PATCH', `/routines/${m[1]}`, { status: body.status });
          const pid = /^\[([a-z0-9-]+)\]/.exec(rt.title ?? '')?.[1];
          note(pid ? [pid] : [], { area: 'routine', action: `routine "${rt.title}" ${body.status === 'active' ? 'resumed' : 'paused'}`, design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true });
        }
        if (p === '/api/config') {
          const requested = body.edit as ConfigEdit;
          const cfgBefore = config();
          const catalogs = requested?.op === 'project-routes' && deps.modelCatalogs
            ? await deps.modelCatalogs(cfgBefore.studio,cfgBefore.accounts,await refreshLogin()) : undefined;
          const r = applyConfigEdit(diskIo(deps.configDir, { readFileSync: (f, e) => readFileSync(f, e), writeFileSync, readdirSync }), requested, deps.homeDir, vars(), catalogs);
          if (r.ok) note(r.describe.projects, { area: 'accounts', action: r.describe.action, details: r.describe.details, design: r.describe.design });
          if (r.ok) {
            loginCache = null;
            const edit = body.edit as ConfigEdit;
            const cfg = config();
            for (const proj of cfg.projects.filter((x) => x.access === 'write' && (r.describe.projects.includes(x.id) || edit.op === 'account-upsert'))) {
              if (edit.op === 'project-routes' || edit.op === 'project-account' || stateOf(instance(vars(), proj)).planned >= 0) {
                flow.prepare(proj);
                if (edit.op === 'project-routes' || edit.op === 'project-account') {
                  try { await deps.applyToAgents(proj.id); }
                  catch (error) { return send(res, 502, { error: 'Saved. Paperclip sync failed: ' + String(error) }); }
                }
              }
            }
          }
          return send(res, r.ok ? 200 : 422, r);
        }
        if (p === '/api/apply') {
          const id = typeof body.project === 'string' ? body.project : '';
          if (!config().projects.some((x) => x.id === id)) return send(res, 422, { error: 'unknown project' });
          const summary = await deps.applyToAgents(id);
          note([id], { area: 'accounts', action: 'accounts applied to the project\'s agents', details: [summary], design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, summary });
        }
        if (p === '/api/secrets') {
          // Only secrets that an api_key account names may be written: this endpoint is not a general secret store.
          const name = typeof body.name === 'string' ? body.name : '';
          const value = typeof body.value === 'string' ? body.value : '';
          const allowed = new Set(Object.values(config().accounts.accounts).flatMap((a) => (a.secretRef ? [a.secretRef] : [])));
          if (!allowed.has(name)) return send(res, 422, { error: `"${name}" is not the secretRef of any api_key account in accounts.yaml` });
          if (value.length < 8 || value.length > 4096 || /\s/.test(value)) return send(res, 422, { error: 'value does not look like an API key' });
          const cid = await company();
          const existing = (await list<{ id: string; name: string }>(`/companies/${cid}/secrets`, 'secrets')).find((s) => s.name === name);
          if (existing) await deps.api.request('POST', `/secrets/${existing.id}/rotate`, { value });
          else await deps.api.request('POST', `/companies/${cid}/secrets`, { name, value, description: 'API key set from the studio console' });
          loginCache = null;
          note([], { area: 'accounts', action: `API key ${existing ? 'replaced' : 'stored'} in Paperclip secret ${name}`, details: ['the key itself is never written here'], design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, name, replaced: !!existing }); // the value is never echoed or logged
        }
        if (p === '/api/users') {
          if (me?.role !== 'owner' || !auth) return send(res, 403, { error: 'owners only' });
          try { if (body.remove) { auth.remove(String(body.remove)); return send(res, 200, { ok: true }); } return send(res, 200, { ok: true, user: auth.add(String(body.name ?? ''), String(body.password ?? ''), body.role === 'owner' ? 'owner' : 'viewer') }); }
          catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
        }
        if (p === '/api/projects/inspect') {
          // Read-only look at a folder before attaching it. POST (not GET) so it carries the token like every other call that touches the disk.
          return send(res, 200, inspectRepo(String(body.repo ?? ''), body.access === 'read-only' ? 'read-only' : 'write', projectCtx()));
        }
        if (p === '/api/projects/create' || p === '/api/projects/attach') {
          const attaching = p === '/api/projects/attach';
          let made; let id: string; let what: string;
          try {
            if (attaching) {
              const spec = body as unknown as AttachProjectSpec;
              made = attachProject({ ...spec, mcp: Array.isArray(spec.mcp) ? spec.mcp : [] }, projectCtx());
              id = spec.id; what = `project ${spec.id} attached (${made.repo}, ${spec.access ?? 'write'})`;
            } else {
              const spec = body as unknown as NewProjectSpec;
              made = createProjectFiles({ ...spec, mcp: Array.isArray(spec.mcp) ? spec.mcp : [] }, projectCtx());
              id = spec.id; what = `project ${spec.id} created (${spec.engine}${spec.engineVersion ? ' ' + spec.engineVersion : ''})`;
            }
          } catch (e) { return send(res, 422, { error: e instanceof Error ? e.message : String(e) }); }
          const steps = [...made.lines];
          try {
            const cfg2 = loadConfig(deps.configDir, (d) => readdirSync(d), deps.homeDir);
            const proj = cfg2.projects.find((x) => x.id === id)!;
            if (proj.access === 'read-only') steps.push('read-only project: no Paperclip project and no agents (watched from the console only)');
            else {
              if (attaching) flow.prepare(proj);
              else await flow.act(proj,'brief',{ brief: body.brief ?? '', gdd: body.gddText ?? '', reference: body.reference ?? '' });
              steps.push(...(await setupProject(deps.api, cfg2.studio, proj, vars())));
              steps.push(await deps.applyToAgents(id));
            }
          } catch (e) { steps.push('Paperclip step did not finish: ' + (e instanceof Error ? e.message : String(e)) + ' (the project file exists; press Apply on the project page to retry)'); }
          note([id], { area: 'project', action: what, details: steps, design: { status: 'n/a', note: 'new project' } });
          return send(res, 200, { ok: true, id, steps });
        }
        if (p === '/api/tasks') {
          const f = await fctx(); const project = f.projects.find((x) => x.id === body.project);
          if (!project) return send(res, 422, { error: 'unknown project' });
          try {
            const text = [body.title, body.description, body.priority, body.department].filter(Boolean).join('\n');
            await flow.act(project, 'intent', { text });
            return send(res, 202, { ok: true, queued: true });
          } catch (e) { return refused(res, e); }
        }
        let t = /^\/api\/agents\/([0-9a-f-]{36})\/(pause|resume|wakeup)$/.exec(p);
        if (t) {
          const ag = await deps.api.request<{ name?: string; metadata?: { studio?: { project?: string; department?: string } } }>('GET', `/agents/${t[1]}`);
          const project = config().projects.find((p) => p.id === ag.metadata?.studio?.project);
          if (t[2] !== 'pause' && (!project || !flow.canWake(project, ag.metadata?.studio?.department))) {
            return send(res, 409, { error: 'Start the project and activate this department first' });
          }
          await deps.api.request('POST', `/agents/${t[1]}/${t[2]}`, t[2] === 'wakeup' ? { source: 'on_demand', reason: 'woken from the console' } : {});
          note(ag.metadata?.studio?.project ? [ag.metadata.studio.project] : [], { area: 'agent', action: `agent ${ag.name ?? t[1]} ${t[2] === 'pause' ? 'paused' : t[2] === 'resume' ? 'resumed' : 'woken up'}`, design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true });
        }
        t = /^\/api\/projects\/([a-z0-9-]{2,40})\/(setup|seed|routines)$/.exec(p);
        if (t) {
          const f = await fctx(); const project = f.projects.find((x) => x.id === t![1]);
          if (!project) return send(res, 422, { error: 'unknown project' });
          let lines: string[];
          if (t[2] === 'setup') { try { lines = await setupProject(deps.api, f.studio, project, f.vars); } catch (e) { return refused(res, e); } }
          else if (t[2] === 'seed') { try { lines = [await deps.applyToAgents(project.id)]; } catch (e) { return refused(res, e); } }
          else { const r = await seedProjectRoutines(deps.api, f.studio, config().routines, project, { enable: body.enable === true }); lines = [`routines: created ${r.created.length}, updated ${r.updated.length}, unchanged ${r.unchanged.length}, skipped ${r.skipped.length}${body.enable === true ? ' (new ones active)' : ' (new ones paused)'}`]; }
          note([project.id], { area: 'project', action: `project ${t[2]}`, details: lines, design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, lines });
        }
        if (p === '/api/security/scan') {
          const f = await fctx(); const project = f.projects.find((x) => x.id === body.project);
          if (!project) return send(res, 422, { error: 'unknown project' });
          const r = scanProjectSecrets(project);
          note([project.id], { area: 'security', action: `secret scan of main: ${r.scanned} files, ${r.findings.length} finding(s)`, details: r.findings.slice(0, 10).map((x) => `${x.rule} ${x.file}:${x.line}`), design: { status: r.findings.length ? 'deviates' : 'matches', note: r.findings.length ? 'secrets must never be in the repo' : '' } });
          return send(res, 200, r);
        }
        if (p === '/api/ops/backup') {
          const pass = typeof body.passphrase === 'string' ? body.passphrase : '';
          if (pass.length < 12) return send(res, 422, { error: 'passphrase must be at least 12 characters' });
          const r = runBackup(instanceDir, dirs.backups, pass);
          note([], { area: 'ops', action: `encrypted backup created (${r.files.map((x) => x.name).join(', ')})`, details: [r.dir, `pruned ${r.pruned} old bundle(s)`], design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, dir: r.dir, files: r.files, pruned: r.pruned });
        }
        if (p === '/api/ops/audit-export') {
          const f = await fctx(); const r = await exportAudit(deps.api, f.studio.company.name, auditFile(dataDir, f.studio.company.name));
          note([], { area: 'ops', action: `audit log exported: +${r.added} entries (total ${r.total})`, design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, ...r });
        }
        if (p === '/api/ops/host-jobs') {
          const action = String(body.action ?? ''); const script = path.join(aiStudio, 'scripts', 'host-jobs.ps1');
          const argsFor: Record<string, string[]> = { 'set-passphrase': ['-SetPassphrase', '-FromStdin'], install: ['-Install'], uninstall: ['-Uninstall'] };
          if (!argsFor[action]) return send(res, 422, { error: 'unknown action' });
          if (action === 'set-passphrase' && (typeof body.passphrase !== 'string' || body.passphrase.length < 12)) return send(res, 422, { error: 'passphrase must be at least 12 characters' });
          const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...argsFor[action]!], { input: action === 'set-passphrase' ? String(body.passphrase) + '\n' : undefined, encoding: 'utf8', timeout: 60_000 });
          if (r.status !== 0) return send(res, 500, { error: (r.stderr || r.stdout || 'host-jobs failed').slice(0, 400) });
          note([], { area: 'ops', action: `host jobs: ${action}`, details: (r.stdout ?? '').split(/\r?\n/).filter(Boolean).slice(0, 6), design: { status: 'n/a', note: '' } });
          return send(res, 200, { ok: true, output: r.stdout });
        }
        if (p === '/api/accounts/login') {
          // Opens a real terminal window running the provider's own login CLI, pointed at THIS account's login directory. The command comes from a
          // fixed table, never from the request; only the account id is taken, and only an existing subscription account with its own directory.
          const id = typeof body.id === 'string' ? body.id : '';
          const a = config().accounts.accounts[id];
          const adapter = a ? ADAPTER_OF_PROVIDER[a.provider] : undefined;
          if (!a || a.kind !== 'subscription' || !a.home || !adapter) return send(res, 422, { error: 'this account signs in with an API key or needs no login: nothing to sign in' });
          const login = LOGIN[adapter]!; mkdirSync(a.home, { recursive: true });
          const env = { ...process.env, ...(HOME_ENV[adapter] && !isDefaultSession(a) ? { [HOME_ENV[adapter]!.env]: a.home } : {}) };
          if (process.platform !== 'win32') return send(res, 501, { error: `run in a terminal: pnpm accounts login ${id}` });
          spawn('cmd.exe', ['/c', 'start', `Log in ${id}`, 'cmd.exe', '/k', [login.cmd, ...login.args].join(' ')], { env, detached: true, stdio: 'ignore' }).unref();
          note([], { area: 'accounts', action: `login started for account ${id}`, details: [login.note ?? 'finish the sign-in in the opened window and browser'], design: { status: 'n/a', note: '' } });
          loginCache = null;
          return send(res, 200, { ok: true, note: login.note ?? 'A terminal window opened. Finish the sign-in in the browser it opens, then press "Re-check".' });
        }
        if (p === '/api/accounts/refresh') { await refreshLogin(true); return send(res, 200, { ok: true }); }
        return send(res, 404, { error: 'not found' });
      }
      return send(res, 405, { error: 'method not allowed' });
    } catch (e) {
      // The answer may already be on the wire (a proxied page that failed halfway): writing headers again would throw and kill the whole console.
      if (res.headersSent) { console.error(`console: request failed after the response started: ${req.method} ${req.url}: ${e instanceof Error ? e.message : String(e)}`); return void res.end(); }
      if (e instanceof PaperclipHttpError) return send(res, 502, { error: `Paperclip said ${e.status}: ${e.body.slice(0, 300)}` });
      return send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });

  // WebSocket upgrades (Paperclip's live updates) are tunnelled byte for byte; the console itself has none.
  server.on('upgrade', (req, socket, head) => {
    if (!hostOk(req) || (req.url ?? '').startsWith('/studio')) return void socket.destroy();
    if (auth) { const sid = new RegExp('(?:^|;\\s*)' + cookieName + '=([^;]+)').exec(String(req.headers.cookie ?? ''))?.[1]; if (!auth.who(sid)) return void socket.destroy(); }
    const up = netConnect(Number(upstream.port), upstream.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(upstreamHeaders(req)).flatMap(([k, v]) => (v === undefined ? [] : Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : [`${k}: ${v}`])), '', ''];
      up.write(lines.join('\r\n')); if (head.length) up.write(head);
      socket.pipe(up); up.pipe(socket);
    });
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  port = (server.address() as { port: number }).port;
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  cookieName = 'studio_sid_' + port;
  const recover = () => { try { flow.restore(); } catch (err) { console.error('Flow restore', err); } };
  recover();
  const watchdog = setInterval(recover, 15000);
  server.once('close', () => clearInterval(watchdog));
  return {
    server, token, port, origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => { if (timer) clearInterval(timer); for (const c of clients) c.res.end(); server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}
