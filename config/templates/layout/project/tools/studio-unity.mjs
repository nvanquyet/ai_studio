#!/usr/bin/env node
// Studio Unity runner for {{NAME}}. No dependencies; works from the repo and from any task worktree of it.
//
//   node tools/studio-unity.mjs test                         EditMode tests in batch mode (exit 0 = green)
//   node tools/studio-unity.mjs playthrough                  PlayMode tests (the scripted playthrough) + one screenshot per Build Settings scene
//   node tools/studio-unity.mjs shot <scene.unity> <out.png> one screenshot of one scene
//   node tools/studio-unity.mjs create --version <v>         create the Unity project (used once by the studio console)
//   node tools/studio-unity.mjs setup --packages "a;b"       main scene + build settings + packages (used by the studio console)
//   node tools/studio-unity.mjs open                         open the Editor (UI) on the project, e.g. so the MCP for Unity server runs
//   node tools/studio-unity.mjs editor                       print the Unity editor this machine would use
//
// The editor is found from UNITY_EDITOR, else Unity Hub's install folders, for the version in ProjectSettings/ProjectVersion.txt.
// Unity runs are serialised per machine with ROOT/.studio/unity.lock so two worktrees never fight for memory.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const UNITY_DIR = '{{UNITY}}';
const unity = path.join(repo, UNITY_DIR);
const fail = (msg, code = 1) => { console.error('studio-unity: ' + msg); process.exit(code); };
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

// ROOT is the first parent holding .studio/layout.json (works from Project/ and from ROOT/.studio/worktrees/<wp>/).
function findRoot() {
  for (let d = repo; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, '.studio', 'layout.json'))) return d;
    if (path.dirname(d) === d) return path.dirname(repo);
  }
}
const ROOT = findRoot();
const layout = (() => { try { return JSON.parse(readFileSync(path.join(ROOT, '.studio', 'layout.json'), 'utf8')); } catch { return {}; } })();
const shotsRoot = path.join(ROOT, layout.screenshots ?? 'Screenshots');
const tmp = path.join(ROOT, '.studio', 'tmp');

function editorVersion() {
  const f = path.join(unity, 'ProjectSettings', 'ProjectVersion.txt');
  if (!existsSync(f)) return null;
  return /m_EditorVersion:\s*(\S+)/.exec(readFileSync(f, 'utf8'))?.[1] ?? null;
}
export function editorCandidates(version, env = process.env, platform = process.platform) {
  const out = [];
  if (env.UNITY_EDITOR) out.push(env.UNITY_EDITOR);
  if (platform === 'win32') {
    const hubs = [path.join(env.ProgramFiles ?? 'C:\\Program Files', 'Unity', 'Hub', 'Editor')];
    try {
      const sec = JSON.parse(readFileSync(path.join(env.APPDATA ?? '', 'UnityHub', 'secondaryInstallPath.json'), 'utf8'));
      if (typeof sec === 'string' && sec) hubs.push(sec);
    } catch { /* no secondary install path */ }
    for (const h of hubs) out.push(path.join(h, version, 'Editor', 'Unity.exe'));
  } else if (platform === 'darwin') out.push(`/Applications/Unity/Hub/Editor/${version}/Unity.app/Contents/MacOS/Unity`);
  else out.push(path.join(os.homedir(), 'Unity', 'Hub', 'Editor', version, 'Editor', 'Unity'));
  return out;
}
function findEditor(version) {
  const c = editorCandidates(version);
  const hit = c.find((p) => existsSync(p));
  if (!hit) fail(`Unity ${version} is not installed on this machine. Looked in:\n  ${c.join('\n  ')}\nInstall it with Unity Hub or set UNITY_EDITOR.`, 4);
  return hit;
}

// One Unity at a time on this machine. A lock older than 2 hours, or whose process is gone, is stale.
async function withLock(fn) {
  const lock = path.join(ROOT, '.studio', 'unity.lock');
  mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + 45 * 60_000;
  for (;;) {
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; }
    catch {
      let stale = false;
      try {
        const pid = Number(readFileSync(lock, 'utf8'));
        stale = Date.now() - statSync(lock).mtimeMs > 2 * 3600_000;
        try { process.kill(pid, 0); } catch { stale = true; }
      } catch { stale = true; }
      if (stale) { rmSync(lock, { force: true }); continue; }
      if (Date.now() > deadline) fail('waited 45 minutes for the Unity lock (' + lock + ')', 5);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  try { return await fn(); } finally { try { if (readFileSync(lock, 'utf8') === String(process.pid)) rmSync(lock, { force: true }); } catch { /* gone */ } }
}

function run(editor, args, logName) {
  mkdirSync(tmp, { recursive: true });
  const log = path.join(tmp, `${Date.now()}-${logName}.log`);
  return new Promise((resolve) => {
    const child = spawn(editor, [...args, '-logFile', log], { stdio: 'ignore', windowsHide: true, env: { ...process.env, STUDIO_SHOTS: process.env.STUDIO_SHOTS ?? shotsRoot } });
    child.on('error', (e) => resolve({ code: 99, log, text: String(e) }));
    child.on('close', (code) => resolve({ code: code ?? 99, log, text: existsSync(log) ? readFileSync(log, 'utf8') : '' }));
  });
}
const keyLines = (text) => text.split(/\r?\n/).filter((l) => /error CS\d+|Exception|\[studio\]|Scripts have compiler errors|Failed|Aborting batchmode/i.test(l)).slice(0, 25).join('\n');

function testSummary(xmlFile) {
  if (!existsSync(xmlFile)) return null;
  const x = readFileSync(xmlFile, 'utf8');
  const run = /<test-run[^>]*>/.exec(x)?.[0] ?? '';
  const num = (k) => Number(new RegExp(k + '="(\\d+)"').exec(run)?.[1] ?? 0);
  const failed = [...x.matchAll(/<test-case[^>]*fullname="([^"]+)"[^>]*result="Failed"/g)].map((m) => m[1]);
  return { total: num('total'), passed: num('passed'), failed: num('failed'), names: failed };
}

async function runTests(platform) {
  const v = editorVersion(); if (!v) fail(`${UNITY_DIR}/ProjectSettings/ProjectVersion.txt not found: the Unity project is not created yet (console: Projects > Create Unity project).`, 3);
  const editor = findEditor(v);
  const xml = path.join(tmp, `${Date.now()}-${platform}-results.xml`);
  const r = await withLock(() => run(editor, ['-batchmode', ...(platform === 'EditMode' ? ['-nographics'] : []), '-projectPath', unity, '-runTests', '-testPlatform', platform, '-testResults', xml], platform.toLowerCase()));
  const s = testSummary(xml);
  if (!s) { console.log(keyLines(r.text) || r.text.slice(-3000)); fail(`${platform} run produced no results (exit ${r.code}). Log: ${r.log}`, r.code || 1); }
  console.log(`${platform}: ${s.passed}/${s.total} passed${s.failed ? ', FAILED: ' + s.names.join(', ') : ''}`);
  if (s.failed || (r.code !== 0 && r.code !== 2)) { console.log(keyLines(r.text)); process.exitCode = 2; }
  return s;
}

async function executeMethod(method, extra, name) {
  const v = editorVersion(); if (!v) fail('the Unity project is not created yet.', 3);
  const editor = findEditor(v);
  const r = await withLock(() => run(editor, ['-batchmode', '-projectPath', unity, '-executeMethod', method, ...extra], name));
  console.log(keyLines(r.text));
  if (r.code !== 0) fail(`${method} failed (exit ${r.code}). Log: ${r.log}`, r.code);
}

const cmd = process.argv[2];
if (cmd === 'editor') {
  const v = arg('--version') ?? editorVersion(); if (!v) fail('no version');
  console.log(findEditor(v));
} else if (cmd === 'open') {
  const v = editorVersion(); if (!v) fail('the Unity project is not created yet.', 3);
  spawn(findEditor(v), ['-projectPath', unity], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  console.log('Unity ' + v + ' opening ' + unity);
} else if (cmd === 'test') {
  await runTests('EditMode');
} else if (cmd === 'playthrough') {
  const out = path.join(shotsRoot, 'playthrough');
  mkdirSync(out, { recursive: true });
  process.env.STUDIO_SHOTS = out;
  const before = Date.now();
  const play = await runTests('PlayMode');
  if (process.exitCode) process.exit(process.exitCode);
  await executeMethod('Studio.Editor.StudioBatch.SceneShots', ['-studioShots', out], 'scene-shots');
  const shots = readdirSync(out).filter((f) => f.endsWith('.png') && statSync(path.join(out, f)).mtimeMs >= before);
  console.log(`playthrough: ${play.total} PlayMode test(s), ${shots.length} screenshot(s) in ${out}`);
  if (!shots.length) fail('no screenshot was written', 6);
} else if (cmd === 'shot') {
  const [scene, png] = [process.argv[3], process.argv[4]];
  if (!scene || !png) fail('usage: shot <Assets/.../Scene.unity> <out.png>');
  await executeMethod('Studio.Editor.StudioBatch.Shot', ['-studioScene', scene, '-studioOut', path.resolve(png)], 'shot');
} else if (cmd === 'create') {
  const v = arg('--version'); if (!v) fail('usage: create --version <unity version>');
  if (existsSync(path.join(unity, 'ProjectSettings', 'ProjectVersion.txt'))) { console.log('Unity project already exists: ' + unity); process.exit(0); }
  const editor = findEditor(v);
  const r = await withLock(() => run(editor, ['-batchmode', '-nographics', '-quit', '-createProject', unity], 'create'));
  if (r.code !== 0 || !existsSync(path.join(unity, 'ProjectSettings', 'ProjectVersion.txt'))) { console.log(keyLines(r.text)); fail(`createProject failed (exit ${r.code}). Log: ${r.log}`, r.code || 1); }
  console.log('Unity ' + v + ' project created: ' + unity);
} else if (cmd === 'import') {
  // Unity packages (.unitypackage) imported headless, one per Editor run (Unity applies one -importPackage per run reliably).
  const files = (arg('--files') ?? '').split(';').map((f) => f.trim()).filter(Boolean);
  if (!files.length) fail('usage: import --files "a.unitypackage;b.unitypackage"');
  const editor = findEditor(editorVersion());
  for (const f of files) {
    if (!existsSync(f)) fail('not found: ' + f);
    const r = await withLock(() => run(editor, ['-batchmode', '-nographics', '-quit', '-projectPath', unity, '-importPackage', path.resolve(f)], 'import'));
    if (r.code !== 0) { console.log(keyLines(r.text)); fail(`import of ${path.basename(f)} failed (exit ${r.code}). Log: ${r.log}`, r.code || 1); }
    console.log('imported ' + path.basename(f));
  }
} else if (cmd === 'setup') {
  await executeMethod('Studio.Editor.StudioBatch.Setup', ['-studioPackages', arg('--packages') ?? ''], 'setup');
} else {
  fail('commands: test | playthrough | shot <scene> <png> | create --version <v> | setup --packages "a;b" | import --files "a;b" | open | editor', 64);
}
