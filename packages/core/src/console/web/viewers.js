// Previews of task outputs: a wireframe viewer for .glb models (no library: parses the GLB container and draws the mesh edges), and the diff view.
import { h } from './dom.js';

const COMPONENT = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

export async function glbViewer(url) {
  const wrap = h('div', { class: 'viewer' });
  const canvas = h('canvas', { width: 560, height: 360 });
  wrap.append(canvas, h('div', { class: 'muted small' }, 'drag to rotate, wheel to zoom'));
  let buf;
  try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); buf = await r.arrayBuffer(); } catch (e) { return h('div', { class: 'muted' }, 'could not load model: ' + e.message); }
  const dv = new DataView(buf);
  if (buf.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) return h('div', { class: 'muted' }, 'not a binary glTF (.glb) file');
  let off = 12, json = null, bin = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data)); else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  if (!json || !bin) return h('div', { class: 'muted' }, 'empty model');
  const src = new DataView(bin);
  const read = (ai) => { // an accessor as a flat array (tightly packed or strided)
    const a = json.accessors[ai], bv = json.bufferViews[a.bufferView];
    const [Arr, size] = COMPONENT[a.componentType]; const n = WIDTH[a.type];
    const base = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || n * size;
    const out = new Arr(a.count * n);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) {
      const o = base + i * stride + k * size;
      out[i * n + k] = Arr === Float32Array ? src.getFloat32(o, true) : size === 4 ? src.getUint32(o, true) : size === 2 ? src.getUint16(o, true) : src.getUint8(o);
    }
    return out;
  };
  const verts = []; const edges = [];
  for (const m of json.meshes || []) for (const pr of m.primitives || []) {
    if (pr.attributes?.POSITION === undefined) continue;
    const base = verts.length / 3; const pos = read(pr.attributes.POSITION); for (const v of pos) verts.push(v);
    const idx = pr.indices !== undefined ? read(pr.indices) : Array.from({ length: pos.length / 3 }, (_, i) => i);
    for (let i = 0; i + 2 < idx.length; i += 3) edges.push([base + idx[i], base + idx[i + 1]], [base + idx[i + 1], base + idx[i + 2]], [base + idx[i + 2], base + idx[i]]);
  }
  if (!verts.length) return h('div', { class: 'muted' }, 'model has no geometry');
  const min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
  for (let i = 0; i < verts.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], verts[i + k]); max[k] = Math.max(max[k], verts[i + k]); }
  const ctr = min.map((v, k) => (v + max[k]) / 2); const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const drawEdges = edges.length > 60000 ? edges.filter((_, i) => i % 3 === 0) : edges;
  let yaw = 0.7, pitch = 0.4, zoom = 1, drag = null; const ctx = canvas.getContext('2d');
  const draw = () => {
    ctx.fillStyle = '#0e1117'; ctx.fillRect(0, 0, 560, 360); ctx.strokeStyle = '#6b8cff'; ctx.lineWidth = 0.6; ctx.globalAlpha = 0.7;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), s = (250 / size) * zoom; const P = [];
    for (let i = 0; i < verts.length; i += 3) {
      const x = verts[i] - ctr[0], y = verts[i + 1] - ctr[1], z = verts[i + 2] - ctr[2];
      const x1 = x * cy - z * sy, z1 = x * sy + z * cy; P.push([280 + x1 * s, 180 - (y * cp - z1 * sp) * s]);
    }
    ctx.beginPath(); for (const [a, b] of drawEdges) { ctx.moveTo(P[a][0], P[a][1]); ctx.lineTo(P[b][0], P[b][1]); } ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = '#8b95a7'; ctx.font = '11px sans-serif'; ctx.fillText(`${verts.length / 3} vertices, ${Math.floor(edges.length / 3)} triangles`, 8, 350);
  };
  canvas.addEventListener('mousedown', (e) => { drag = [e.clientX, e.clientY]; });
  window.addEventListener('mouseup', () => { drag = null; });
  window.addEventListener('mousemove', (e) => { if (!drag) return; yaw += (e.clientX - drag[0]) * 0.01; pitch = Math.max(-1.5, Math.min(1.5, pitch + (e.clientY - drag[1]) * 0.01)); drag = [e.clientX, e.clientY]; draw(); });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom = Math.max(0.3, Math.min(5, zoom * (e.deltaY < 0 ? 1.1 : 0.9))); draw(); }, { passive: false });
  draw();
  return wrap;
}

/** Unified diff as lines coloured by kind; text is set with textContent only. */
export function diffView(text) {
  const box = h('div', { class: 'diff' });
  for (const line of text.split('\n')) {
    const cls = line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') ? 'dh' : line.startsWith('@@') ? 'dc' : line.startsWith('+') ? 'da' : line.startsWith('-') ? 'dd' : '';
    box.append(h('div', { class: cls }, line || ' '));
  }
  return box;
}
