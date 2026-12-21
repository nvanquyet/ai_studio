import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync , mkdirSync } from 'node:fs';
import path from 'node:path';
import { LIMITS, agyInput, buildBundle, buildPrompt, enforceViewed, parseAgyStream, parseReviewFiles, parseVerdict } from '../packages/core/src/review/agyReview.mjs';

function run(cmd, args, input, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), 15 * 60000);
    child.once('error', reject);
    child.stdin.on('error', () => {});
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { err = (err + data).slice(-4000); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(Error((err + ' ' + out.slice(-1200)).trim() || cmd + ' exited ' + code));
      else resolve(out);
    });
    child.stdin.end(input);
  });
}

// A fresh, read-only session for each planning, QA or review decision. Never inherit billing credentials.
// A tool-less text call needs no project context: an empty cwd keeps CLAUDE.md, agents and skills (about 49k tokens) out of every call.
function neutralDir(home) { const d = path.join(home, 'neutral'); mkdirSync(d, { recursive: true }); return d; }
export async function ask(target, account, prompt, cwd, images = []) {
  const env = { ...process.env };
  for (const key of ['PAPERCLIP_API_KEY','OPENAI_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','GEMINI_API_KEY','GOOGLE_API_KEY','CODEX_API_KEY']) delete env[key];
  if (account.kind === 'api_key') throw Error('Use a signed-in CLI for local decisions. API keys stay in Paperclip.');
  const effort = target.effort ? ['--effort', target.effort] : [];
  if (account.provider === 'antigravity') {
    const raw = await run('agy', ['--model', target.model, ...effort, '--mode', 'plan', '--sandbox', '--print', '',
      '--input-format', 'stream-json', '--output-format', 'stream-json'], agyInput(prompt), cwd, env);
    const a = parseAgyStream(raw);
    if (a.error || !a.text) throw Error(a.error || 'Empty Antigravity response');
    return { text: a.text, viewed: a.viewed, tokens: tokens(a.usage) };
  }
  if (account.provider === 'claude') {
    const content = images.map(({ abs }) => {
      const media_type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' }[path.extname(abs).toLowerCase()];
      if (!media_type) throw Error('Unsupported image type for Claude');
      return { type: 'image', source: { type: 'base64', media_type, data: readFileSync(abs, 'base64') } };
    });
    const input = images.length ? JSON.stringify({ type: 'user', message: { role: 'user', content: [...content,
      { type: 'text', text: prompt + '\nImages are attached in listed order. Examine them directly without tools.' }] } }) + '\n' : prompt;
    const raw = await run('claude', ['-p', '--model', target.model, ...effort,
      ...(images.length ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']),
      '--no-session-persistence', '--tools', '', '--permission-mode', 'plan'], input, neutralDir(account.home), { ...env, CLAUDE_CONFIG_DIR: account.home });
    const a = JSON.parse(images.length ? raw.trim().split(/\r?\n/).at(-1) : raw);
    if (a.is_error || !a.result) throw Error(a.result || 'Empty Claude response');
    return { text: a.result, viewed: images.map((i) => i.abs), tokens: tokens(a.usage) };
  }
  if (account.provider !== 'openai') throw Error('No local model driver for ' + account.provider);
  const args = ['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '-m', target.model,
    ...(target.effort ? ['-c', 'model_reasoning_effort="' + target.effort + '"'] : []),
    ...images.flatMap((i) => ['-i', i.abs]), '-'];
  const raw = await run('codex', args, prompt + (images.length ? '\nAll listed images are attached in order. Inspect them directly.' : ''), cwd, { ...env, CODEX_HOME: account.home });
  const events = raw.trim().split(/\r?\n/).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const text = events.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').at(-1)?.item.text;
  if (!text) throw Error(events.find((e) => e.error)?.error?.message || 'Empty Codex response');
  return { text, viewed: images.map((i) => i.abs), tokens: events.reduce((n, e) => n + tokens(e.usage), 0) };
}

const tokens = (u) => Number(u?.input_tokens ?? u?.inputTokens ?? 0) + Number(u?.output_tokens ?? u?.outputTokens ?? 0);

export async function review(issue, evidence, brief, request, test, opts = {}) {
  const root = evidence.cwd;
  const roots = opts.roots ?? [];
  const files = [...new Set([...parseReviewFiles(issue.description), ...evidence.files])];
  const within = (base, abs) => { const back = path.relative(realpathSync(base), realpathSync(abs)); return !back.startsWith('..') && !path.isAbsolute(back) && !/(^|[\\/])\.git([\\/]|$)/i.test(back); };
  const safe = (abs) => {
    if (!existsSync(abs)) return false;
    return [root, ...roots.filter((r) => existsSync(r))].some((b) => within(b, abs)) && statSync(abs).isFile() && statSync(abs).size < 8 * 1024 * 1024;
  };
  const bundle = buildBundle(root, files, (abs) => safe(abs) ? readFileSync(abs, 'utf8') : null, LIMITS, safe, roots);
  const prompt = buildPrompt({ title: issue.title, description: issue.description + '\nQA output:\n' + test + '\nClient requirements:\n' + brief, bundle, rubric: opts.rubric ?? '' });
  const res = await request('cross-review', prompt, root, bundle.images, evidence.account);
  const { verdict } = enforceViewed(parseVerdict(res.text), bundle.images, res.viewed);
  if (verdict !== 'pass') throw Error('Review ' + verdict + ': ' + res.text.slice(-1500));
  return res.text;
}
