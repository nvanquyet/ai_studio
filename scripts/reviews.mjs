// Parallel independent review with fail-over between providers. Reads the author's branch worktree, not the main checkout.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { LIMITS, agyInput, buildBundle, buildPrompt, enforceViewed, parseAgyStream, parseReviewFiles, parseVerdict } from '../packages/core/src/review/agyReview.mjs';

const CODEX_HOME = path.join(import.meta.dirname, '..', 'data', 'accounts', 'codex-main');
const MAX_IMAGES = 8;
const BACKENDS = [ { name: 'codex-1', provider: 'openai' }, { name: 'codex-2', provider: 'openai' }, { name: 'agy', provider: 'antigravity' } ];
const busy = new Set();
const coolUntil = {};
const reviewing = new Set();
const QUOTA = /session limit|usage limit|quota|rate.?limit|429|exhausted/i;

export const readText = (abs) => { try { return statSync(abs).isFile() ? readFileSync(abs, 'utf8') : null; } catch { return null; } };

/** The files to judge: what the issue lists plus what the branch really changed (text first, a capped number of images). */
export function reviewFiles(description, changed, isUnity) {
  const usable = changed.filter((f) => !/\.(meta|svg)$/i.test(f) || /(^|\/)(ref|reference)\/[^/]*sheet/i.test(f));
  const images = usable.filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).slice(0, MAX_IMAGES);
  const text = usable.filter((f) => /\.(cs|md|json|ps1|shader|hlsl|py|asmdef)$/i.test(f));
  const files = [...new Set([...parseReviewFiles(description), ...text, ...images])];
  if (isUnity) files.push('docs/unity-standards.md');
  return [...new Set(files)];
}

const run = (cmd, args, { input, cwd, env }) => new Promise((resolve) => {
  const child = spawn(cmd, args, { cwd, env, shell: process.platform === 'win32', windowsHide: true });
  let out = ''; let err = '';
  const timer = setTimeout(() => child.kill(), 20 * 60_000);
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  child.stdin.end(input);
});

async function ask(backend, prompt, root, images) {
  if (backend.provider === 'antigravity') {
    const r = await run('agy', ['--model', 'gemini-4-hydrogen-high', '--mode', 'plan', '--print', '""', '--input-format', 'stream-json', '--output-format', 'stream-json'], { input: agyInput(prompt), cwd: root, env: process.env });
    const p = parseAgyStream(r.out);
    return { text: p.text, error: p.error ?? (p.text ? null : r.err.slice(-400)), viewed: p.viewed };
  }
  const args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-m', 'gpt-5.6-luna', ...images.flatMap((i) => ['-i', `"${i.abs}"`]), '-'];
  const r = await run('codex', args, { input: `${prompt}\n\nThe listed images are ATTACHED to this message in the same order: look at them directly instead of using read_file.`, cwd: root, env: { ...process.env, CODEX_HOME } });
  return { text: r.out.trim(), error: r.code === 0 && r.out.trim() ? null : r.err.slice(-600), viewed: images.map((i) => i.abs) };
}

/** Starts reviews for issues in review on every free backend. `onVerdict` records the decision. */
export function scheduleReviews({ issues, workerProvider, repo, log, onVerdict }) {
  for (const issue of issues) {
    if (reviewing.has(issue.id)) continue;
    const free = BACKENDS.filter((b) => !busy.has(b.name) && !(coolUntil[b.provider] > Date.now()));
    if (!free.length) return;
    // Prefer a different provider than the author's.
    const backend = free.find((b) => b.provider !== workerProvider(issue)) ?? free[0];
    busy.add(backend.name); reviewing.add(issue.id);
    (async () => {
      const branch = /-b (task\/[\w./-]+)/.exec(issue.description ?? '')?.[1];
      const wt = branch && path.join(repo, '.claude', 'worktrees', branch.slice(5));
      const root = wt && existsSync(wt) ? wt : repo;
      let changed = [];
      try { if (branch) changed = execFileSync('git', ['-C', repo, 'diff', '--name-only', '--diff-filter=AM', `master...${branch}`], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { /* no branch: judge the listed files */ }
      const isUnity = changed.some((f) => f.startsWith('UNITY_PROJECT')) || /unity|scene|prefab/i.test(issue.title);
      const read = (abs) => readText(abs) ?? readText(path.join(repo, path.relative(root, abs)));
      const bundle = buildBundle(root, reviewFiles(issue.description, changed, isUnity), read, LIMITS, (abs) => existsSync(abs));
      log(`${issue.identifier}: review by ${backend.name}: ${bundle.included.length} files, ${bundle.images.length} images`);
      const res = await ask(backend, buildPrompt({ title: `${issue.identifier}: ${issue.title}`, description: issue.description ?? '', bundle }), root, bundle.images);
      if (res.error) {
        if (QUOTA.test(res.error)) coolUntil[backend.provider] = Date.now() + 30 * 60_000;
        log(`${issue.identifier}: ${backend.name} failed: ${res.error.replace(/\s+/g, ' ').slice(0, 200)}`);
        return;
      }
      const { verdict, notOpened } = enforceViewed(parseVerdict(res.text), bundle.images, res.viewed);
      await onVerdict(issue, verdict, `**Independent review (${backend.name})** - verdict: \`${verdict.toUpperCase()}\`\nFiles ${bundle.included.length}, images ${bundle.images.length - notOpened.length}/${bundle.images.length}.\n\n${res.text}`);
    })().catch((e) => log(`${issue.identifier}: review crashed: ${e.message}`)).finally(() => { busy.delete(backend.name); reviewing.delete(issue.id); });
  }
}
