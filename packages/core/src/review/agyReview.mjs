// Independent reviewer on Antigravity (`agy`). Run by the Paperclip `process` adapter (department "cross-review"), or by hand:
//   node agyReview.mjs --local review.json        review described by a file, print the result, touch nothing else
//   node agyReview.mjs                            as a Paperclip agent: find my assigned issue, review it, comment the verdict on it
//
// Why this exists: the Gemini CLI no longer accepts a personal Google sign-in, so the Google-family reviewer runs through Antigravity.
// Rule of this file: the pure functions (everything exported except `main`) decide; `main` only does I/O around them.
//
// What the reviewer can and cannot do (measured on this machine, see docs/decisions/006):
//  - `agy` headless only answers through stdin stream-json; it is denied tools, so every file it must judge is inlined in the prompt;
//  - a bundle above ~140 KB (25 KB per file) is truncated by agy, so the bundle is capped here and says what it left out;
//  - text files are inlined; images (png/jpg/webp inside the repo) are opened by agy itself with its read-only read_file tool, and the
//    stream is checked: an image that was not really opened never counts, and a PASS is downgraded to CONCERNS.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const LIMITS = { totalBytes: 240_000, fileBytes: 130_000 };
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const BINARY_EXT = new Set(['.gif', '.bmp', '.tga', '.psd', '.fbx', '.blend', '.glb', '.gltf', '.obj', '.wav', '.mp3', '.ogg', '.mp4', '.mov', '.zip', '.7z', '.dll', '.exe', '.asset', '.prefab', '.unity', '.uasset', '.umap', '.pdf', '.ttf', '.otf']);
const SECRET_NAME = /(^|[\\/])(\.env[^\\/]*|id_rsa[^\\/]*|[^\\/]*\.(pem|key|pfx|p12)|[^\\/]*secret[^\\/]*|credentials[^\\/]*)$/i;

/** Repo-relative paths named in an issue description: lines such as `- path: src/Rules/Attack.cs` or a `Review files:` bullet list. */
export function parseReviewFiles(description) {
  const out = [];
  let inList = false;
  for (const raw of String(description ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^(review files|files to review|evidence|files)\s*:\s*(.*)$/i.exec(line);
    if (head) { inList = true; if (head[2]) out.push(...head[2].split(/[,;]\s*/)); continue; }
    if (inList) {
      const m = /^[-*]\s+(?:path:\s*)?`?([^`\s][^`]*?)`?\s*$/.exec(line);
      if (m) out.push(m[1]); else if (line === '') continue; else inList = false;
    }
  }
  return [...new Set(out.map((p) => p.trim()).filter(Boolean))];
}

/**
 * Is `rel` a file the reviewer may read? Inside the repo, not a secret, not binary. Returns a reason when not.
 * `imageRoots`: folders outside the repo whose IMAGES may be opened by absolute path (art previews, mockups, screenshots).
 */
export function checkReadable(root, rel, imageRoots = []) {
  if (path.isAbsolute(rel)) {
    const abs = path.resolve(rel);
    const inside = imageRoots.some((r) => { const b = path.relative(path.resolve(r), abs); return b && !b.startsWith('..') && !path.isAbsolute(b); });
    if (inside && IMAGE_EXT.has(path.extname(abs).toLowerCase()) && !SECRET_NAME.test(abs)) return { ok: true, abs, rel: abs.split(path.sep).join('/'), image: true };
    return { ok: false, reason: 'absolute path: use a repo-relative path' };
  }
  const abs = path.resolve(root, rel);
  const back = path.relative(root, abs);
  if (back.startsWith('..') || path.isAbsolute(back)) return { ok: false, reason: 'outside the project repo' };
  if (SECRET_NAME.test(back)) return { ok: false, reason: 'looks like a secret file' };
  const ext = path.extname(abs).toLowerCase();
  if (BINARY_EXT.has(ext)) return { ok: false, reason: 'binary file: not inspected' };
  return { ok: true, abs, rel: back.split(path.sep).join('/'), image: IMAGE_EXT.has(ext) };
}

/**
 * Inline files into one text bundle within the limits. `read(abs)` returns the file text or null. Pure given `read`.
 * Nothing is dropped silently: every skipped or shortened file is reported so the reviewer can say it could not see it.
 */
export function buildBundle(root, paths, read, limits = LIMITS, exists = () => true, imageRoots = []) {
  const included = []; const notInspected = []; const truncated = []; const images = [];
  let total = 0; let text = '';
  for (const rel of paths) {
    const c = checkReadable(root, rel, imageRoots);
    if (!c.ok) { notInspected.push({ path: rel, reason: c.reason }); continue; }
    if (c.image) { if (exists(c.abs)) images.push({ rel: c.rel, abs: c.abs }); else notInspected.push({ path: rel, reason: 'file not found' }); continue; }
    let body = read(c.abs);
    if (body === null) { notInspected.push({ path: rel, reason: 'file not found' }); continue; }
    if (body.includes('\u0000')) { notInspected.push({ path: rel, reason: 'binary content' }); continue; }
    if (Buffer.byteLength(body) > limits.fileBytes) { body = body.slice(0, limits.fileBytes) + '\n[... truncated by the bundle limit ...]'; truncated.push(c.rel); }
    const block = `\n===== FILE ${c.rel} =====\n${body}\n===== END ${c.rel} =====\n`;
    if (total + Buffer.byteLength(block) > limits.totalBytes) { notInspected.push({ path: rel, reason: 'bundle size limit reached' }); continue; }
    total += Buffer.byteLength(block); text += block; included.push(c.rel);
  }
  return { text, included, truncated, notInspected, images, bytes: total };
}

export const RUBRIC = [
  'You are an INDEPENDENT reviewer. Another AI made this work; you did not. Do not be polite: find what is wrong.',
  'Judge only what is in the bundle. Do not run commands and do not ask to run anything; use ONLY your read_file tool, and only on the images listed below. Do not invent files, results or screenshots.',
  'For each acceptance criterion: say MET, NOT MET or NOT VERIFIED, and quote the file and line or text that proves it.',
  'Evidence rule: a claim without evidence in the bundle (test output, simulation numbers, a screenshot you could inspect) is NOT VERIFIED, never MET.',
  'Images listed under "Images you must open" are evidence: open EACH with your read_file tool (one call per image, exact path) before judging, then say concretely what you see (shapes, colours, proportions, defects). Never describe an image you did not open: that criterion is NOT VERIFIED.',
  'For visual work compare against the reference image given in the task: silhouette, proportions, palette, material, readability at the size the game shows it. Name every deviation. Style drift, muddy contrast and unreadable game information are defects. If the story needs a screenshot or render and none was provided, the verdict cannot be PASS.',
  'Check the work against the design text given in the bundle, not against what seems plausible.',
  'Every MUST rule in the project rubric below (and in docs/unity-standards.md when it is in the bundle) is an acceptance criterion: name each violation. Generic or vague praise is forbidden; judge as a senior engine lead, art director and player would.',
  'Scope: items the task description or the CTO explicitly defers to a named later work package, and legacy code the diff does not touch, are out of scope; do not fail the work for them. Only judge what this diff changes.',
  'PRODUCT FIRST: judge the built product, not the paperwork. Compile and test results plus the screenshots or renders are the evidence. Never fail or raise concerns for document wording, missing narrative reports, evidence file formatting or log truncation when a passing test result and the needed screenshot or render exist. A diff that only changes documents gets VERDICT: PASS.',
  'End your answer with exactly one last line: VERDICT: PASS, VERDICT: CONCERNS or VERDICT: FAIL.',
  'PASS only if every criterion is MET with evidence you inspected. Any NOT VERIFIED means CONCERNS at best.',
].join('\n');

export function buildPrompt({ title, description, bundle, rubric = '' }) {
  const skipped = bundle.notInspected.map((n) => `- ${n.path}: ${n.reason}`).join('\n') || '- none';
  const cut = bundle.truncated.map((p) => `- ${p}`).join('\n') || '- none';
  return [
    RUBRIC, ...(rubric.trim() ? ['', '# Project rubric (MUST rules of this game)', rubric.trim()] : []), '', `# Task under review: ${title}`, '', String(description ?? '').trim(), '',
    '# Images you must open with read_file (exact paths)', (bundle.images ?? []).map((i) => `- ${i.abs}  (${i.rel})`).join('\n') || '- none', '',
    '# Files NOT inspected (you must treat anything that depended on them as NOT VERIFIED)', skipped, '',
    '# Files cut short by the size limit', cut, '', '# Bundle', bundle.text || '(empty)',
  ].join('\n');
}

/** One NDJSON line for `agy --input-format stream-json`. */
export const agyInput = (prompt) => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n';

/** Join the answer text out of `agy --output-format stream-json` output. Also returns the first error event, if any. */
export function parseAgyStream(stdout) {
  let text = ''; let error = null; let usage = null; const viewed = new Set();
  for (const line of String(stdout).split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    const s = ev.step_update;
    if (s?.step_type === 'agent_response' && typeof s.text_delta === 'string') text += s.text_delta;
    if (s?.usage) usage = s.usage;
    if (s?.step_type === 'tool' && s.state === 'DONE' && s.tool_name === 'read_file' && typeof s.tool_info?.parameters?.Path === 'string') viewed.add(normPath(s.tool_info.parameters.Path));
    if (!error && (ev.error || s?.error)) error = String(ev.error?.message ?? ev.error ?? s.error?.message ?? s.error);
  }
  return { text: text.trim(), error, usage, viewed: [...viewed] };
}

const normPath = (p) => path.resolve(String(p).replace(/^file:\/+/i, '')).toLowerCase();

/** A PASS stands only if agy really opened every image it was given; otherwise it is CONCERNS. Returns the verdict and the images it never opened. */
export function enforceViewed(verdict, images, viewed) {
  const seen = new Set((viewed ?? []).map(normPath));
  const notOpened = (images ?? []).filter((i) => !seen.has(normPath(i.abs))).map((i) => i.rel);
  return { verdict: verdict === 'pass' && notOpened.length ? 'concerns' : verdict, notOpened };
}

/** pass | concerns | fail | unknown. Only an explicit final VERDICT line counts; anything else is "unknown" and never approves. */
export function parseVerdict(text) {
  const all = [...String(text).matchAll(/^\s*\**VERDICT:\s*(PASS|CONCERNS|FAIL)\**\s*$/gim)];
  if (all.length === 0) return 'unknown';
  const last = all[all.length - 1][1].toLowerCase();
  const tail = String(text).trimEnd().split(/\r?\n/).pop() ?? '';
  return /VERDICT:/i.test(tail) ? last : 'unknown';
}

export function runAgy(prompt, { model, cwd, timeoutMs = 900_000, command = 'agy', spawnFn = spawn } = {}) {
  return new Promise((resolve) => {
    const args = ['--mode', 'plan', '--print', '', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    if (model) args.push('--model', model);
    const child = spawnFn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = ''; let err = ''; let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { child.kill(); finish({ ok: false, error: `agy timed out after ${Math.round(timeoutMs / 1000)}s`, stdout: out, stderr: err }); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish({ ok: false, error: `cannot start agy: ${e.message}`, stdout: out, stderr: err }));
    child.on('close', (code) => finish({ ok: code === 0, error: code === 0 ? null : `agy exited with code ${code}`, stdout: out, stderr: err }));
    child.stdin.end(agyInput(prompt));
  });
}

/** The comment posted on the issue. Fixed header so the merge gate and the console can read the verdict without parsing prose. */
export function formatComment({ verdict, text, bundle, model, usage, notOpened = [] }) {
  return [
    `**Independent review (Antigravity${model ? `, ${model}` : ''})** - verdict: \`${verdict.toUpperCase()}\``,
    `Inspected ${bundle.included.length} file(s), ${bundle.bytes} bytes; images opened: ${(bundle.images?.length ?? 0) - notOpened.length}/${bundle.images?.length ?? 0}${notOpened.length ? ` (NOT opened: ${notOpened.join(', ')}; a PASS was downgraded)` : ''}; not inspected: ${bundle.notInspected.length}.${usage ? ` Tokens: ${JSON.stringify(usage)}.` : ''}`,
    '', text,
  ].join('\n');
}

const api = (base, token, runId) => async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(runId ? { 'x-paperclip-run-id': runId } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
};

/** Oldest open issue assigned to this agent. The Paperclip list endpoint is asked for it and the answer is filtered again here. */
export function pickAssigned(issues, agentId) {
  const open = new Set(['todo', 'in_progress', 'in_review', 'blocked', 'backlog']);
  return (Array.isArray(issues) ? issues : issues?.issues ?? [])
    .filter((i) => i.assigneeAgentId === agentId && open.has(i.status))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0] ?? null;
}

async function main(argv, env) {
  const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const model = env.AGY_MODEL || undefined;
  const readText = (abs) => (existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, 'utf8') : null);

  let title; let description; let root; let post = null;
  if (flag('--local')) {
    const spec = JSON.parse(readFileSync(flag('--local'), 'utf8'));
    ({ title, description } = spec); root = path.resolve(spec.repo ?? process.cwd());
    if (Array.isArray(spec.files)) description += `\n\nReview files:\n${spec.files.map((f) => `- ${f}`).join('\n')}`;
  } else {
    const base = env.PAPERCLIP_API_URL, agentId = env.PAPERCLIP_AGENT_ID, companyId = env.PAPERCLIP_COMPANY_ID;
    if (!base || !agentId || !companyId) throw new Error('not run by Paperclip: PAPERCLIP_API_URL / PAPERCLIP_AGENT_ID / PAPERCLIP_COMPANY_ID missing (use --local for a manual review)');
    const call = api(base, env.PAPERCLIP_API_KEY, env.PAPERCLIP_RUN_ID);
    const issue = pickAssigned(await call('GET', `/api/companies/${companyId}/issues?assigneeAgentId=${agentId}`), agentId);
    if (!issue) { console.log('no open issue assigned to this reviewer'); return 0; }
    // The list endpoint cuts descriptions at ~1200 characters: read the full issue.
    const full = await call('GET', `/api/issues/${issue.id}`);
    if (full && typeof full.description === 'string') issue.description = full.description;
    title = `${issue.identifier ?? issue.id}: ${issue.title}`; description = issue.description ?? ''; root = path.resolve(env.PAPERCLIP_WORKSPACE_CWD || process.cwd());
    // Paperclip treats a review as finished only when the reviewer records a decision: done = approved, in_progress = changes requested.
    post = (body, verdict) => call('PATCH', `/api/issues/${issue.id}`, { status: verdict === 'pass' ? 'done' : 'in_progress', comment: body });
  }

  const wanted = parseReviewFiles(description);
  // Unity work is always judged against the project's standards, whether or not the author listed them.
  if (/UNITY_PROJECT|unity|scene|prefab/i.test(`${title}\n${description}`) && existsSync(path.join(root, 'docs/unity-standards.md')) && !wanted.includes('docs/unity-standards.md')) wanted.push('docs/unity-standards.md');
  const bundle = buildBundle(root, wanted, readText, LIMITS, (abs) => existsSync(abs) && statSync(abs).isFile());
  const res = await runAgy(buildPrompt({ title, description, bundle }), { model, cwd: root });
  const parsed = parseAgyStream(res.stdout);
  if (!res.ok || parsed.error || !parsed.text) {
    console.error(`review failed: ${res.error ?? parsed.error ?? 'empty answer'}\n${res.stderr.slice(0, 500)}`);
    return 1;
  }
  const { verdict, notOpened } = enforceViewed(parseVerdict(parsed.text), bundle.images, parsed.viewed);
  const comment = formatComment({ verdict, text: parsed.text, bundle, model, usage: parsed.usage, notOpened });
  if (post) await post(comment, verdict);
  console.log(comment);
  return 0;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('agyReview.mjs')) {
  main(process.argv.slice(2), process.env).then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
