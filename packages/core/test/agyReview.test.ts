import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { accountsSchema, canStart, pickReviewer, planSeed, projectSchema, providerOf, studioSchema, validateAccounts } from '../src/index.js';
import { agyInput, buildBundle, buildPrompt, checkReadable, formatComment, enforceViewed, parseAgyStream, parseReviewFiles, parseVerdict, pickAssigned, runAgy, LIMITS } from '../src/review/agyReview.mjs';

const ROOT = 'C:\\repo';
const studio = studioSchema.parse({
  version: 1, company: { name: 'T' },
  providers: { claude: { maxConcurrent: 3 }, openai: { maxConcurrent: 2 }, antigravity: { maxConcurrent: 1 }, local: { maxConcurrent: 4 } },
  adapterProvider: { claude_local: 'claude', codex_local: 'openai', process: 'local' },
  departments: [
    { id: 'engineering', name: 'Eng', adapter: 'codex_local', model: 'gpt-5.6-luna', account: 'codex-b', reviewers: ['cross-review', 'qa'], roles: [{ id: 'lead', title: 'Lead' }] },
    { id: 'qa', name: 'QA', adapter: 'claude_local', model: 'claude-haiku-5-5', account: 'claude-a', reviewers: ['engineering'], roles: [{ id: 'qa', title: 'QA' }] },
    { id: 'design', name: 'Design', adapter: 'claude_local', account: 'claude-a', reviewers: ['cross-review', 'engineering'], roles: [{ id: 'cd', title: 'CD' }] },
    {
      id: 'cross-review', name: 'Independent Review', adapter: 'process', provider: 'antigravity', model: 'gemini-4-hydrogen-high', account: 'antigravity-main', reviewers: ['qa'],
      process: { command: 'node', args: ['C:\\studio\\agyReview.mjs'] }, roles: [{ id: 'independent-reviewer', title: 'Independent Reviewer' }],
    },
  ],
  profiles: { lean: ['engineering', 'qa', 'design', 'cross-review'] },
});
const accounts = accountsSchema.parse({
  version: 1,
  accounts: {
    'claude-a': { provider: 'claude', kind: 'subscription', label: 'Claude A', home: 'C:\\acc\\claude-a' },
    'codex-b': { provider: 'openai', kind: 'subscription', label: 'Codex B', home: 'C:\\acc\\codex-b' },
    'antigravity-main': { provider: 'antigravity', kind: 'none', label: 'Antigravity login of this PC' },
  },
});
const project = projectSchema.parse({ version: 1, id: 'deck', name: 'Deck', repo: 'D:\\Work\\deck', engine: 'unity', profile: 'lean', test: { command: 'echo' } });
const dept = (id: string) => studio.departments.find((d) => d.id === id)!;

describe('provider override', () => {
  it('uses the department provider before the adapter mapping', () => {
    expect(providerOf(studio, dept('cross-review'))).toBe('antigravity');
    expect(providerOf(studio, dept('qa'))).toBe('claude');
  });
  it('rejects an unknown provider and a process block on another adapter', () => {
    const base = { version: 1, company: { name: 'T' }, providers: { claude: { maxConcurrent: 1 } }, adapterProvider: {}, profiles: {} };
    expect(studioSchema.safeParse({ ...base, departments: [{ id: 'aa', name: 'A', adapter: 'process', provider: 'nope', account: 'x', roles: [{ id: 'rr', title: 'R' }] }] }).success).toBe(false);
    expect(studioSchema.safeParse({ ...base, departments: [{ id: 'aa', name: 'A', adapter: 'claude_local', account: 'x', process: { command: 'node' }, roles: [{ id: 'rr', title: 'R' }] }] }).success).toBe(false);
  });
  it('the antigravity provider has its own concurrency cap', () => {
    expect(canStart(studio, [{ department: 'cross-review' }], 'cross-review')).toEqual({ ok: false, reason: 'department_full' });
    const wide = studioSchema.parse({ ...studio, departments: studio.departments.map((d) => (d.id === 'cross-review' ? { ...d, maxConcurrent: 2 } : d)) });
    expect(canStart(wide, [{ department: 'cross-review' }], 'cross-review')).toEqual({ ok: false, reason: 'provider_full' });
  });
  it('account validation accepts a kind-none account for the process adapter and rejects a provider mismatch', () => {
    expect(validateAccounts(studio, accounts, [project])).toEqual([]);
    const wrong = accountsSchema.parse({ version: 1, accounts: { ...accounts.accounts, 'antigravity-main': { provider: 'local', kind: 'none', label: 'wrong provider' } } });
    expect(validateAccounts(studio, wrong, [project]).some((i) => i.message.includes('antigravity'))).toBe(true);
  });
});

describe('independent review is chosen and wired', () => {
  const agents = [
    { id: 'a-cr', department: 'cross-review', provider: 'antigravity', isLead: true },
    { id: 'a-qa', department: 'qa', provider: 'claude', isLead: true },
    { id: 'a-eng', department: 'engineering', provider: 'openai', isLead: true },
  ];
  it('engineering work goes to the Antigravity reviewer, never to its own department', () => {
    expect(pickReviewer(studio, 'engineering', agents)?.id).toBe('a-cr');
    expect(pickReviewer(studio, 'qa', agents)?.id).toBe('a-eng');
  });
  it('seeds the reviewer as a process agent with the command, the model in AGY_MODEL, and no model flag', () => {
    const plan = planSeed(studio, accounts, project, { agentNames: new Set(), secrets: new Map() }, { allowedRoots: ['D:\\Work'], deniedPaths: [] });
    const a = plan.agents.find((x) => x.department === 'cross-review')!;
    expect(plan.problems).toEqual([]);
    expect(a.create.adapterType).toBe('process');
    expect(a.create.adapterConfig).toMatchObject({ command: 'node', args: ['C:\\studio\\agyReview.mjs'], env: { AGY_MODEL: 'gemini-4-hydrogen-high' } });
    expect(a.create.adapterConfig).not.toHaveProperty('model');
    expect(a.create.metadata).toMatchObject({ studio: { provider: 'antigravity' } });
  });
});

describe('bundle', () => {
  const files: Record<string, string> = { 'src/Rules.cs': 'class Rules {}', 'big.txt': 'x'.repeat(LIMITS.fileBytes + 10), 'a.bin': 'ab\u0000cd' };
  const read = (abs: string) => files[abs.replace(/\\/g, '/').replace('C:/repo/', '')] ?? null;
  it('reads only text inside the repo and reports everything it did not inspect', () => {
    const b = buildBundle(ROOT, ['src/Rules.cs', 'shot.png', '../secret.txt', '.env', 'a.bin', 'missing.cs', 'big.txt', 'C:\\Windows\\x.txt'], read, LIMITS, () => false);
    expect(b.included).toEqual(['src/Rules.cs', 'big.txt']);
    expect(b.truncated).toEqual(['big.txt']);
    expect(Object.fromEntries(b.notInspected.map((n) => [n.path, n.reason]))).toEqual({
      'shot.png': 'file not found',
      '../secret.txt': 'outside the project repo',
      '.env': 'looks like a secret file',
      'a.bin': 'binary content',
      'missing.cs': 'file not found',
      'C:\\Windows\\x.txt': 'absolute path: use a repo-relative path',
    });
  });
  it('stops at the total size limit and says so', () => {
    const b = buildBundle(ROOT, ['one.txt', 'two.txt'], () => 'y'.repeat(20_000), { totalBytes: 25_000, fileBytes: 25_000 });
    expect(b.included).toEqual(['one.txt']);
    expect(b.notInspected).toEqual([{ path: 'two.txt', reason: 'bundle size limit reached' }]);
  });
  it('the prompt carries the rubric, the task, what was not inspected and the bundle', () => {
    const b = buildBundle(ROOT, ['src/Rules.cs', 'shot.png'], read, LIMITS, () => false);
    const p = buildPrompt({ title: 'AIG-1: rules', description: 'Implement attack.', bundle: b });
    expect(p).toContain('INDEPENDENT reviewer');
    expect(p).toContain('- shot.png: file not found');
    expect(p).toContain('===== FILE src/Rules.cs =====');
    expect(p).toContain('the verdict cannot be PASS');
    expect(p).toContain('Images you must open with read_file');
  });
  it('images inside the repo are handed to the reviewer to open, not inlined; missing or outside ones are reported', () => {
    const b = buildBundle(ROOT, ['evidence/card.png', 'evidence/missing.png', '../x.png', 'bin/a.gif'], read, LIMITS, (abs) => abs.replace(/\\/g, '/').endsWith('evidence/card.png'));
    expect(b.images).toHaveLength(1);
    expect(b.images[0]).toMatchObject({ rel: 'evidence/card.png' });
    expect(b.text).toBe('');
    expect(b.notInspected.map((n) => n.path)).toEqual(['evidence/missing.png', '../x.png', 'bin/a.gif']);
    const p = buildPrompt({ title: 't', description: 'd', bundle: b });
    expect(p).toContain('evidence/card.png');
    expect(p).toContain('Never describe an image you did not open');
  });
  it('a PASS stands only when every image was really opened', () => {
    const images = [{ rel: 'a.png', abs: 'C:\\repo\\a.png' }, { rel: 'b.png', abs: 'C:\\repo\\b.png' }];
    expect(enforceViewed('pass', images, ['C:\\repo\\A.PNG', 'c:/repo/b.png'])).toEqual({ verdict: 'pass', notOpened: [] });
    expect(enforceViewed('pass', images, ['C:\\repo\\a.png'])).toEqual({ verdict: 'concerns', notOpened: ['b.png'] });
    expect(enforceViewed('fail', images, [])).toEqual({ verdict: 'fail', notOpened: ['a.png', 'b.png'] });
    expect(enforceViewed('pass', [], [])).toEqual({ verdict: 'pass', notOpened: [] });
  });
  it('reads which files agy opened from the tool events', () => {
    const ev = (state: string, p: string) => JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state, tool_name: 'read_file', tool_info: { parameters: { Path: p } } } });
    const r = parseAgyStream([ev('ACTIVE', 'C:\\repo\\a.png'), ev('DONE', 'C:\\repo\\a.png')].join('\n'));
    expect(r.viewed).toHaveLength(1);
  });
  it('checkReadable refuses key and pem files', () => {
    expect(checkReadable(ROOT, 'keys/server.pem').ok).toBe(false);
    expect(checkReadable(ROOT, 'src/Ok.cs').ok).toBe(true);
  });
});

describe('issue text and answer parsing', () => {
  it('finds the review files in a description', () => {
    const d = 'Do the thing.\n\nReview files:\n- src/A.cs\n- `tests/A.test.cs`\n- path: design/gdd/rules.md\n\nOther text';
    expect(parseReviewFiles(d)).toEqual(['src/A.cs', 'tests/A.test.cs', 'design/gdd/rules.md']);
    expect(parseReviewFiles('Files: a.cs, b.cs')).toEqual(['a.cs', 'b.cs']);
    expect(parseReviewFiles('nothing here')).toEqual([]);
  });
  it('joins the streamed answer and keeps usage and errors', () => {
    const lines = [
      { event: 'init', init: {} },
      { event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Looks ok.\nVERD' } },
      { event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'ICT: PASS', usage: { input_tokens: 5 } } },
      { event: 'step_update', step_update: { step_type: 'user_input', text_delta: 'ignored' } },
    ].map((l) => JSON.stringify(l)).join('\n');
    expect(parseAgyStream(lines)).toEqual({ text: 'Looks ok.\nVERDICT: PASS', error: null, usage: { input_tokens: 5 }, viewed: [] });
    expect(parseAgyStream(JSON.stringify({ event: 'error', error: { message: 'quota' } })).error).toBe('quota');
  });
  it('only an explicit last VERDICT line approves', () => {
    expect(parseVerdict('x\nVERDICT: PASS')).toBe('pass');
    expect(parseVerdict('**VERDICT: FAIL**')).toBe('fail');
    expect(parseVerdict('VERDICT: PASS\nbut then I changed my mind')).toBe('unknown');
    expect(parseVerdict('looks fine to me')).toBe('unknown');
    expect(parseVerdict('VERDICT: PASS\nVERDICT: CONCERNS')).toBe('concerns');
  });
  it('picks the oldest open issue assigned to this agent', () => {
    const issues = [
      { id: '3', assigneeAgentId: 'me', status: 'done', createdAt: '2026-01-01' },
      { id: '2', assigneeAgentId: 'me', status: 'in_review', createdAt: '2026-01-03' },
      { id: '1', assigneeAgentId: 'me', status: 'todo', createdAt: '2026-01-02' },
      { id: '4', assigneeAgentId: 'other', status: 'todo', createdAt: '2025-01-01' },
    ];
    expect(pickAssigned(issues, 'me')?.id).toBe('1');
    expect(pickAssigned({ issues }, 'me')?.id).toBe('1');
    expect(pickAssigned([], 'me')).toBeNull();
  });
  it('the comment starts with a fixed verdict header', () => {
    const c = formatComment({ verdict: 'concerns', text: 'body', bundle: { text: '', included: ['a'], truncated: [], notInspected: [], images: [], bytes: 9 }, model: 'm' });
    expect(c.split('\n')[0]).toBe('**Independent review (Antigravity, m)** - verdict: `CONCERNS`');
  });
});

describe('runAgy', () => {
  const fake = (stdout: string, code = 0) => () => {
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: () => void };
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
    let got = ''; child.stdin.on('data', (d) => { got += d; });
    child.stdin.on('end', () => { (child as unknown as { got: string }).got = got; child.stdout.end(stdout); setImmediate(() => child.emit('close', code)); });
    return child;
  };
  it('sends the prompt as one stream-json line and returns stdout', async () => {
    const r = await runAgy('hello', { spawnFn: fake('{"event":"init"}\n') as never });
    expect(r).toMatchObject({ ok: true, error: null });
    expect(r.stdout).toContain('init');
    expect(agyInput('hello')).toBe('{"event":"user","message":{"content":"hello"}}\n');
  });
  it('reports a non-zero exit', async () => {
    const r = await runAgy('x', { spawnFn: fake('', 3) as never });
    expect(r).toMatchObject({ ok: false, error: 'agy exited with code 3' });
  });
});
