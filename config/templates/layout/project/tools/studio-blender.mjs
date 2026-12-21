#!/usr/bin/env node
// Blender without a window, for the 3D and animation lanes. Every command runs `blender --background`; nothing opens on screen.
//   node tools/studio-blender.mjs version
//   node tools/studio-blender.mjs render <file.blend> <out.png> [--frame N] [--size 1024]   still image (preview / turnaround frame)
//   node tools/studio-blender.mjs turntable <file.blend> <outDir> [--views 4] [--size 768]  N renders around the model
//   node tools/studio-blender.mjs export <file.blend> <out.fbx|out.glb>                     FBX for Unity, GLB for review
//   node tools/studio-blender.mjs run <script.py> [-- args...]                               any bpy script, headless
// Blender is found through BLENDER, then the Blender Foundation folders, then PATH. Previews belong in Modeling/3D/Previews or
// Modeling/Animation/Previews; exports in .../Export (see docs/FOLDERS.md).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const fail = (m, code = 2) => { console.error('studio-blender: ' + m); process.exit(code); };
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };

function findBlender() {
  if (process.env.BLENDER && existsSync(process.env.BLENDER)) return process.env.BLENDER;
  const bases = process.platform === 'win32' ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Blender Foundation')] : process.platform === 'darwin' ? ['/Applications'] : ['/usr/bin', '/snap/bin'];
  for (const b of bases) {
    if (!existsSync(b)) continue;
    if (process.platform === 'darwin' && existsSync(path.join(b, 'Blender.app'))) return path.join(b, 'Blender.app', 'Contents', 'MacOS', 'Blender');
    const dirs = readdirSync(b).filter((n) => /^blender/i.test(n)).sort((x, y) => y.localeCompare(x, undefined, { numeric: true }));
    for (const d of dirs) { const exe = path.join(b, d, process.platform === 'win32' ? 'blender.exe' : 'blender'); if (existsSync(exe)) return exe; }
    if (existsSync(path.join(b, 'blender'))) return path.join(b, 'blender');
  }
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['blender'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim().split(/\r?\n/)[0];
  fail('Blender not found: install it, or set BLENDER to blender.exe', 3);
}
function blender(args) {
  const exe = findBlender();
  const r = spawnSync(exe, ['--background', '--factory-startup', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  if (r.status !== 0 || /Traceback|Error:/m.test(out)) { console.log(out.split(/\r?\n/).filter((l) => /Error|Traceback|Warning/i.test(l)).slice(-15).join('\n')); fail(`blender exited ${r.status}`, r.status || 1); }
  return out;
}
const py = (s) => JSON.stringify(path.resolve(s).replace(/\\/g, '/'));
const cmd = process.argv[2];
if (cmd === 'version') {
  console.log(blender(['--version']).split(/\r?\n/).find((l) => /^Blender/.test(l)) ?? 'Blender');
} else if (cmd === 'render') {
  const [file, out] = [process.argv[3], process.argv[4]]; if (!file || !out) fail('usage: render <file.blend> <out.png> [--frame N] [--size 1024]');
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const size = Number(arg('--size', '1024'));
  blender([path.resolve(file), '--python-expr', `import bpy; s=bpy.context.scene; s.frame_set(${Number(arg('--frame', '1'))}); s.render.resolution_x=${size}; s.render.resolution_y=${size}; s.render.image_settings.file_format='PNG'; s.render.filepath=${py(out)}; bpy.ops.render.render(write_still=True)`]);
  console.log('rendered ' + path.resolve(out));
} else if (cmd === 'turntable') {
  const [file, dir] = [process.argv[3], process.argv[4]]; if (!file || !dir) fail('usage: turntable <file.blend> <outDir> [--views 4] [--size 768]');
  mkdirSync(path.resolve(dir), { recursive: true });
  const views = Number(arg('--views', '4')); const size = Number(arg('--size', '768'));
  blender([path.resolve(file), '--python-expr', [
    'import bpy, math, mathutils', 's=bpy.context.scene', `s.render.resolution_x=${size}; s.render.resolution_y=${size}; s.render.image_settings.file_format='PNG'`,
    'objs=[o for o in s.objects if o.type=="MESH"]', 'pts=[o.matrix_world @ mathutils.Vector(c) for o in objs for c in o.bound_box] or [mathutils.Vector((0,0,0))]',
    'c=sum(pts, mathutils.Vector())/len(pts); r=max((p-c).length for p in pts)*2.6+0.5',
    'cam=s.camera or bpy.data.objects.new("StudioCam", bpy.data.cameras.new("StudioCam"))', 'if cam.name not in s.objects: s.collection.objects.link(cam)', 's.camera=cam',
    `for i in range(${views}):`, `  a=2*math.pi*i/${views}; cam.location=(c.x+r*math.sin(a), c.y-r*math.cos(a), c.z+r*0.35)`,
    '  cam.rotation_euler=(c-cam.location).to_track_quat("-Z","Y").to_euler()', `  s.render.filepath=${py(dir)}+"/view_%02d.png"%i`, '  bpy.ops.render.render(write_still=True)',
  ].join('\n')]);
  console.log(`rendered ${views} view(s) into ${path.resolve(dir)}`);
} else if (cmd === 'export') {
  const [file, out] = [process.argv[3], process.argv[4]]; if (!file || !out) fail('usage: export <file.blend> <out.fbx|out.glb>');
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const glb = /\.gl(b|tf)$/i.test(out);
  blender([path.resolve(file), '--python-expr', glb
    ? `import bpy; bpy.ops.export_scene.gltf(filepath=${py(out)}, export_format='GLB')`
    : `import bpy; bpy.ops.export_scene.fbx(filepath=${py(out)}, apply_scale_options='FBX_SCALE_UNITS', bake_space_transform=True, use_mesh_modifiers=True, add_leaf_bones=False)`]);
  console.log('exported ' + path.resolve(out));
} else if (cmd === 'run') {
  const script = process.argv[3]; if (!script) fail('usage: run <script.py> [-- args...]');
  const i = process.argv.indexOf('--');
  console.log(blender(['--python', path.resolve(script), ...(i > 0 ? ['--', ...process.argv.slice(i + 1)] : [])]).split(/\r?\n/).filter((l) => !/^(Blender|Read|Color management)/.test(l)).join('\n').trim());
} else {
  fail('commands: version | render <blend> <png> | turntable <blend> <dir> | export <blend> <fbx|glb> | run <script.py>', 64);
}
