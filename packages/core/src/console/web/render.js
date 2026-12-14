// Studio floor renderer (canvas 2D, no libs). One virtual office, three cameras:
//   2d  = top-down blueprint, agents are dots        25d = isometric (orthographic) office with stylised figures
//   3d  = perspective orbit camera, low-poly box figures (drag = orbit, shift-drag = pan, wheel = zoom, dblclick = reset)
// World units: x right, y toward the viewer ("south"), z up. Rooms sit on a grid separated by corridors; every
// room has a door in its south wall that opens on the corridor below it. Agents walk door -> corridor -> door.
// Dev only: add `&demo=1` to the page URL to locally fake running agents / an active review edge / an approval card.
const COLORS = { running: '#3ddc97', idle: '#6b8cff', waiting: '#ffb84d', error: '#ff5d6c', off: '#4a5262', paused: '#b48cff', ok: '#3ddc97' };
const PRESETS = { '2d': { yaw: 0, pitch: Math.PI / 2, persp: false }, '25d': { yaw: Math.PI / 4, pitch: 0.72, persp: false }, '3d': { yaw: 0.6, pitch: 0.62, persp: true } };
const RW = 7.5, RD = 5.5, G = 3, WT = 0.22, WALL_H = 1.9, LOW_H = 0.4, PD = 95, SPEED = 2.7, LIGHT = [0.3, 0.95];
const SKIN = ['#f1c9a5', '#e0a878', '#c68642', '#8d5a3b', '#ffdbb4'], HAIR = ['#2b1d12', '#6b3f1d', '#d9b45a', '#222831', '#a34a28', '#8a8f98'];
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296; };
const shadeCache = new Map();
function shade(hex, f) { // '#rrggbb' * brightness factor, memoised
  const key = hex + f; let v = shadeCache.get(key); if (v) return v;
  const n = parseInt(hex.slice(1), 16); v = `rgb(${[n >> 16, (n >> 8) & 255, n & 255].map((x) => Math.max(0, Math.min(255, Math.round(x * f))))})`; shadeCache.set(key, v); return v;
}
function hslHex(h, s, l) { const a = s * Math.min(l, 1 - l), f = (n) => { const k = (n + h * 12) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return `#${f(0)}${f(8)}${f(4)}`; }

export function createGraph(canvas, handlers) {
  const ctx = canvas.getContext('2d');
  const QS = new URLSearchParams(location.search), DEMO = QS.get('demo') === '1'; // dev-only URL params: demo=1, zoom=2, px=-300, py=0 (initial camera), warm=8 (fast-forward the walk simulation N seconds)
  const st = { snap: null, mode: '25d', cam: { ...PRESETS['25d'], zoom: 1, panX: 0, panY: 0 }, sel: null, hover: null, mouse: null, screen: new Map(), drag: null, dpr: 1, w: 0, h: 0,
    lay: null, sig: '', ents: new Map(), fit: { S: 20, bx: 0, by: 0 }, padR: 0, cx0: 0, last: 0, hits: [], polys: [], missions: [], nodes: new Map(), issueOf: new Map(), tokens: [] };

  // ---------------------------------------------------------------- camera
  function trig() { const c = st.cam; c.cy = Math.cos(c.yaw); c.sy = Math.sin(c.yaw); c.cp = Math.cos(c.pitch); c.sp = Math.sin(c.pitch); }
  function proj(x, y, z) {
    const c = st.cam, L = st.lay, X = x - L.cx, Y = y - L.cy, x1 = X * c.cy - Y * c.sy, y1 = X * c.sy + Y * c.cy, near = y1 * c.cp + z * c.sp;
    const k = c.persp ? PD / Math.max(8, PD - near) : 1, S = st.fit.S * c.zoom;
    return { x: st.cx0 + c.panX + (x1 * k - st.fit.bx) * S, y: st.h / 2 + c.panY + ((y1 * c.sp - z * c.cp) * k - st.fit.by) * S, n: near, k };
  }
  function fitCamera() { // scale/centre so the whole campus fits the canvas at the mode's preset camera
    if (!st.lay) return;
    const save = st.cam; st.cam = { ...PRESETS[st.mode], zoom: 1, panX: 0, panY: 0 }; trig(); st.fit = { S: 1, bx: 0, by: 0 };
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const [px, py] of [[0, 0], [st.lay.W, 0], [st.lay.W, st.lay.H], [0, st.lay.H]]) for (const z of [-0.5, st.mode === '2d' ? 0 : WALL_H + 0.8]) { const p = proj(px, py, z); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const bw = x1 - x0, bh = y1 - y0, S = Math.min((st.w - st.padR) * 0.95 / bw, st.h * 0.92 / bh);
    st.fit = { S, bx: (x0 + x1) / 2 - st.cx0, by: (y0 + y1 - st.h) / 2 }; st.cam = save; trig();
  }
  const camVec = (x, y, z) => { // vector from a world point toward the camera
    const c = st.cam; if (!c.persp) return [c.cp * c.sy, c.cp * c.cy, c.sp];
    const L = st.lay, d = PD * 1.0; return [L.cx + c.cp * c.sy * d - x, L.cy + c.cp * c.cy * d - y, c.sp * d - z];
  };
  const faceFront = (nx, ny) => nx * st.cam.sy + ny * st.cam.cy > 0.05; // does a wall with outward normal (nx,ny) face the camera?

  // ---------------------------------------------------------------- layout (deterministic from department order)
  function buildLayout(snap) {
    const depts = snap.nodes.filter((n) => n.kind === 'department'), n = depts.length;
    const cols = Math.max(3, Math.ceil(Math.sqrt((n + 3) * 0.8))), span = cols % 2 ? 3 : 2, rows = Math.max(1, Math.ceil((n + span) / cols));
    const ctoRow = Math.floor((rows - 1) / 2), ctoCol = Math.floor((cols - span) / 2), PX = RW + G, PY = RD + G, ox = G, oy = G * 0.8;
    const L = { rooms: new Map(), cols, rows, PX, PY, W: cols * PX + G, H: rows * PY + G * 1.4, ox, oy, gaps: [] };
    L.cx = L.W / 2; L.cy = L.H / 2;
    const mk = (id, node, col, row, wCells, cto) => {
      const r = { id, node, x: ox + col * PX, y: oy + row * PY, w: wCells * RW + (wCells - 1) * G, d: RD, row, cto, off: node?.status === 'off', hue: hash(id), desks: [], agents: [] };
      r.cx = r.x + r.w / 2; r.doorX = r.cx; r.cy = r.y + RD + G / 2; r.pitch = 2.3; L.rooms.set(id, r); return r;
    };
    mk('cto', snap.nodes.find((x) => x.kind === 'cto'), ctoCol, ctoRow, span, true);
    let q = 0; // fill rows left to right, skipping the CTO block; a partial last row is centred
    for (let r = 0; r < rows && q < n; r++) {
      const slots = []; for (let c = 0; c < cols; c++) if (!(r === ctoRow && c >= ctoCol && c < ctoCol + span)) slots.push(c);
      const take = Math.min(slots.length, n - q), shift = r === rows - 1 && r !== ctoRow ? (slots.length - take) / 2 : 0;
      for (let i = 0; i < take; i++) { const d = depts[q++], c = slots[i]; mk(d.id, d, c + shift, r, 1); }
    }
    for (let k = 0; k <= cols; k++) if (!(k > ctoCol && k < ctoCol + span)) L.gaps.push(ox + k * PX - G / 2); // vertical corridors (not through the CTO block)
    const byDept = new Map(); for (const a of snap.nodes) if (a.kind === 'agent') { const id = 'dept:' + a.department; if (!byDept.has(id)) byDept.set(id, []); byDept.get(id).push(a); }
    for (const r of L.rooms.values()) { // desks
      if (r.cto) { r.desks = [{ x: r.cx, y: r.y + 1.7, seat: { x: r.cx, y: r.y + 2.6 }, big: true }]; r.agents = []; continue; }
      const list = (byDept.get(r.id) || []).slice().sort((a, b) => a.id.localeCompare(b.id)); r.agents = list;
      const n2 = list.length, dc = n2 <= 3 ? Math.max(1, n2) : Math.min(4, Math.ceil(n2 / 2)), dr = Math.ceil(n2 / dc), pitch = Math.min(2.3, (r.w - 1.2) / Math.max(1, dc)); r.pitch = pitch;
      const rowGap = dr > 1 ? Math.min(1.9, (RD - 2.9) / (dr - 1)) : 0;
      list.forEach((a, i) => { const c = i % dc, rw = Math.floor(i / dc), x = r.cx + (c - (dc - 1) / 2) * pitch, y = r.y + (dr > 1 ? 1.25 : 1.9) + rw * rowGap; r.desks.push({ x, y, seat: { x, y: y + 0.85 }, owner: a.id }); });
    }
    return L;
  }
  const roomAt = (x, y) => { for (const r of st.lay.rooms.values()) if (x >= r.x - 0.3 && x <= r.x + r.w + 0.3 && y >= r.y - 0.3 && y <= r.y + r.d + 0.3) return r; return null; };
  const cyOfRow = (row) => st.lay.oy + row * st.lay.PY + RD + G / 2;
  const rowNear = (y) => Math.max(0, Math.min(st.lay.rows - 1, Math.round((y - st.lay.oy - RD - G / 2) / st.lay.PY)));
  function route(a, b) { // waypoint list from a to b: out through the door, along corridors, in through the other door
    const ra = roomAt(a.x, a.y), rb = roomAt(b.x, b.y), pts = [], front = (r) => r.y + r.d - 0.7, inDesk = (r, p) => p.y < r.y + r.d - 1.1;
    const leave = (r, p) => { if (inDesk(r, p)) { const ax = p.x + r.pitch / 2; pts.push({ x: ax, y: p.y }, { x: ax, y: front(r) }); } else pts.push({ x: p.x, y: front(r) }); };
    const enter = (r, p) => { if (inDesk(r, p)) { const ax = p.x + r.pitch / 2; pts.push({ x: ax, y: front(r) }, { x: ax, y: p.y }); } pts.push({ x: p.x, y: p.y }); };
    if (ra) leave(ra, a);
    if (ra && ra === rb) { enter(rb, b); return pts; }
    const rowA = ra ? ra.row : rowNear(a.y), rowB = rb ? rb.row : rowNear(b.y), cyA = cyOfRow(rowA), cyB = cyOfRow(rowB), ax = ra ? ra.doorX : a.x, bx = rb ? rb.doorX : b.x;
    if (ra) pts.push({ x: ax, y: front(ra) }, { x: ax, y: cyA });
    if (rowA !== rowB) { let vx = st.lay.gaps[0], bd = 1e9; for (const g of st.lay.gaps) { const d = Math.abs(ax - g) + Math.abs(g - bx); if (d < bd) { bd = d; vx = g; } } pts.push({ x: vx, y: cyA }, { x: vx, y: cyB }); }
    pts.push({ x: bx, y: cyB });
    if (rb) { pts.push({ x: bx, y: front(rb) }); enter(rb, b); } else pts.push(b);
    return pts;
  }

  // ---------------------------------------------------------------- snapshot -> entities, missions
  function applyDemo(s) { // local-only fake activity so walking/working can be screenshotted
    const nodes = s.nodes.map((n) => ({ ...n })), edges = s.edges.map((e) => ({ ...e })), ag = (d) => nodes.filter((n) => n.kind === 'agent' && n.department === d);
    const run = (n) => { if (n) n.status = 'running'; };
    const eng = ag('engineering'), des = ag('design'), qa = ag('qa'), sec = ag('security');
    run(eng[0]); run(eng[1]); run(des[0]); run(des[1]); if (qa[0]) qa[0].status = 'waiting'; if (sec[0]) sec[0].status = 'error';
    const act = (f, t, kind) => { let e = edges.find((x) => x.from === f && x.to === t && x.kind === kind); if (!e) edges.push(e = { from: f, to: t, kind }); e.active = true; };
    act('dept:engineering', 'dept:qa', 'review'); act('dept:design', 'dept:engineering', 'review'); act('dept:devops', 'dept:security', 'review');
    if (eng[0]) { nodes.push({ id: 'issue:demo', kind: 'issue', label: 'GD-42', sub: 'demo issue', status: 'running', x: 0, y: 0, z: 0 }); edges.push({ from: 'issue:demo', to: eng[0].id, kind: 'works', active: true }); }
    nodes.push({ id: 'card:demo', kind: 'card', label: 'Approve merge', sub: 'demo', status: 'waiting', department: 'qa', x: 0, y: 0, z: 0 }); edges.push({ from: 'card:demo', to: 'cto', kind: 'approval', active: true });
    return { ...s, nodes, edges };
  }
  function setSnapshot(s) {
    if (st.initialCam) { st.initialCam = false; setTimeout(() => setMode(st.mode, true), 0); }
    if (DEMO) s = applyDemo(s);
    st.snap = s; st.nodes = new Map(s.nodes.map((n) => [n.id, n]));
    const sig = s.nodes.filter((n) => n.kind === 'department' || n.kind === 'agent').map((n) => n.id + (n.department || '') + (n.status === 'off' ? '0' : '1')).join('|');
    if (sig !== st.sig || !st.lay) { st.sig = sig; st.lay = buildLayout(s); fitCamera(); }
    // entities: agents (and the CTO) live at their desk until told otherwise
    for (const r of st.lay.rooms.values()) {
      if (r.cto) { const e = ent('cto'); e.home = r.desks[0].seat; if (e.fresh) { e.x = e.home.x; e.y = e.home.y; e.fresh = false; } continue; }
      r.desks.forEach((d) => { const e = ent(d.owner); e.home = d.seat; e.room = r; if (e.fresh) { e.x = d.seat.x; e.y = d.seat.y - 0.0; e.fresh = false; } });
    }
    for (const id of [...st.ents.keys()]) if (!st.nodes.has(id) && !id.startsWith('cto')) st.ents.delete(id);
    // who works on which issue, which departments are reviewing whom
    st.issueOf = new Map(); st.missions = [];
    const roomOfNode = (id) => { const n = st.nodes.get(id); if (!n) return null; if (n.kind === 'department') return n.id; if (n.kind === 'agent') return 'dept:' + n.department; if (n.kind === 'issue') { const w = s.edges.find((e) => e.kind === 'works' && e.from === id); return w ? roomOfNode(w.to) : null; } return null; };
    for (const e of s.edges) {
      if (e.kind === 'works' && st.nodes.get(e.from)?.kind === 'issue') st.issueOf.set(e.to, e.from);
      if (e.active && (e.kind === 'review' || e.kind === 'reviewing')) { const a = roomOfNode(e.from), b = roomOfNode(e.to); if (a && b && a !== b && st.lay.rooms.get(b) && !st.lay.rooms.get(b).off && st.lay.rooms.get(a)) st.missions.push({ key: e.from + e.to, from: a, to: b }); }
    }
    for (const n of s.nodes) if (n.kind === 'card') { // approval cards fly to the CTO inbox
      const e = ent(n.id); if (e.fresh) { const dr = st.lay.rooms.get('dept:' + n.department) || [...st.lay.rooms.values()].find((r) => !r.cto && !r.off); e.fresh = false; e.card = true;
        e.x = dr.doorX; e.y = dr.cy; const c = st.lay.rooms.get('cto'); e.slot = [...st.nodes.values()].filter((m) => m.kind === 'card').findIndex((m) => m.id === n.id); e.home = { x: c.cx + 3.2 + e.slot * 0.5, y: c.y + 2.5 }; e.path = route(e, e.home); }
    }
    st.cardIdx = 0;
  }
  function ent(id) { let e = st.ents.get(id); if (!e) { e = { id, x: 0, y: 0, path: [], hd: -Math.PI / 2, walk: 0, state: 'home', wait: 4 + hash(id) * 14, fresh: true, mission: null, cool: 0, seed: hash(id), home: { x: 0, y: 0 } }; st.ents.set(id, e); } return e; }
  const statusOf = (id) => st.nodes.get(id)?.status || 'idle';

  function update(dt) {
    const L = st.lay; if (!L) return;
    // pick one courier per active review edge (prefer a running agent), once
    for (const m of st.missions) {
      const room = L.rooms.get(m.from); if (!room || !room.agents.length) continue;
      const pool = room.agents.filter((a) => statusOf(a.id) === 'running'), list = pool.length ? pool : room.agents, a = list[Math.floor(hash(m.key) * list.length)], e = st.ents.get(a.id);
      if (e && !e.mission && e.state === 'home' && !e.path.length && e.cool <= 0) { const tr = L.rooms.get(m.to); e.mission = m; e.state = 'go'; e.carry = '#ffb84d'; const slot = (hash(a.id) * 3 | 0) - 1; e.path = route(e, { x: tr.doorX + slot * 0.9, y: tr.y + tr.d - 1.5 }); }
    }
    for (const e of st.ents.values()) {
      e.cool -= dt;
      if (e.path.length) { // follow the waypoint polyline at constant speed, turning smoothly
        const p = e.path[0], dx = p.x - e.x, dy = p.y - e.y, d = Math.hypot(dx, dy), step = (e.card ? 3.4 : SPEED) * dt;
        const target = Math.atan2(dy, dx); let da = ((target - e.hd + Math.PI * 3) % (Math.PI * 2)) - Math.PI; e.hd += da * Math.min(1, dt * 12);
        if (d <= step) { e.x = p.x; e.y = p.y; e.path.shift(); } else { e.x += dx / d * step; e.y += dy / d * step; }
        e.walk += step; e.moving = true; continue;
      }
      e.moving = false;
      if (e.card) continue;
      if (e.state === 'go') { e.state = 'dwell'; e.wait = 1.3; }
      else if (e.state === 'dwell') { e.wait -= dt; if (e.wait <= 0) { e.state = 'back'; e.path = route(e, e.home); } }
      else if (e.state === 'back' || e.state === 'wander-back') { e.state = 'home'; e.mission = null; e.carry = null; e.cool = 2.5; }
      else if (e.state === 'wander') { e.wait -= dt; if (e.wait <= 0) { e.state = 'wander-back'; e.path = route(e, e.home); e.wait = 8 + e.seed * 14; } }
      else { // at the desk: face the desk; idle agents occasionally stroll
        e.hd += (-Math.PI / 2 - e.hd) * Math.min(1, dt * 6); e.wait -= dt;
        if (e.wait <= 0 && e.id !== 'cto' && !e.mission && !st.missions.some((m) => m.from === e.room?.id) && statusOf(e.id) !== 'running' && e.room) {
          const r = e.room; e.state = 'wander'; e.wait = 2 + Math.random() * 2; e.path = route(e, { x: r.x + 1 + Math.random() * (r.w - 2), y: r.y + r.d - 1.0 - Math.random() * 0.5 });
        } else if (e.wait <= 0) e.wait = 6 + Math.random() * 14;
      }
    }
  }

  // ---------------------------------------------------------------- drawing primitives
  const poly = (pts, fill, stroke, lw) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.lineWidth = lw || 1; ctx.strokeStyle = stroke; ctx.stroke(); } };
  const text = (s, x, y, color, size, bold, align) => { ctx.font = `${bold ? '600 ' : ''}${size}px "Segoe UI", sans-serif`; ctx.fillStyle = color; ctx.textAlign = align || 'center'; ctx.fillText(String(s).slice(0, 34), x, y); };
  const initials = (s) => s.split(/[\s&/]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  function pill(s, x, y, color, size, bg) { // text on a small dark plate, anchored bottom-centre at x,y
    ctx.font = `600 ${size}px "Segoe UI", sans-serif`; const w = ctx.measureText(s).width + size * 0.9;
    ctx.fillStyle = bg || 'rgba(8,11,18,.78)'; roundRect(x - w / 2, y - size - 1, w, size + 5, 4); ctx.fill(); text(s, x, y + 1, color, size, true);
  }
  // box: centre (cx,cy), footprint w (along yaw) x d, base z0, height h. Draws top + the side faces that face the camera.
  function box(cx, cy, z0, w, d, h, color, yaw = 0, bp) {
    const co = Math.cos(yaw), si = Math.sin(yaw), hw = w / 2, hd = d / 2, loop = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
    const W = loop.map(([a, b]) => [cx + a * co - b * si, cy + a * si + b * co]);
    if (st.mode === '2d') { poly(W.map((p) => proj(p[0], p[1], 0)), bp ? bp[0] : 'rgba(120,170,230,.18)', bp ? bp[1] : 'rgba(150,195,245,.75)', 1); return; }
    const top = W.map((p) => proj(p[0], p[1], z0 + h)), bot = W.map((p) => proj(p[0], p[1], z0)), v = camVec(cx, cy, z0 + h / 2);
    for (let i = 0; i < 4; i++) { // outward normal of edge i->i+1 is the perpendicular
      const a = W[i], b = W[(i + 1) % 4], nx = b[1] - a[1], ny = -(b[0] - a[0]), len = Math.hypot(nx, ny) || 1;
      if ((nx * v[0] + ny * v[1]) / len <= 0) continue;
      const lit = 0.55 + 0.4 * Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1]) / len), j = (i + 1) % 4;
      poly([bot[i], bot[j], top[j], top[i]], shade(color, lit), 'rgba(0,0,0,.22)', 0.6);
    }
    poly(top, shade(color, bp === 'wall' ? 1.38 : 1.12), 'rgba(255,255,255,.1)', 0.6);
  }

  // ---------------------------------------------------------------- scene
  function draw(t) {
    const snap = st.snap, L = st.lay; st.screen.clear(); st.hits = []; st.polys = [];
    const mode = st.mode, S = st.fit.S * st.cam.zoom, is2 = mode === '2d', items = [], over = [], add = (n, f) => items.push({ n, f });
    // ---- background + ground
    if (is2) { ctx.fillStyle = '#0c1a2b'; ctx.fillRect(0, 0, st.w, st.h); ctx.strokeStyle = 'rgba(110,160,220,.08)'; ctx.lineWidth = 1; ctx.beginPath(); for (let x = 0; x <= L.W; x += 1) { const a = proj(x, 0, 0), b = proj(x, L.H, 0); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } for (let y = 0; y <= L.H; y += 1) { const a = proj(0, y, 0), b = proj(L.W, y, 0); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } ctx.stroke(); }
    else {
      const g = ctx.createRadialGradient(st.w / 2, st.h * 0.45, 40, st.w / 2, st.h * 0.5, Math.max(st.w, st.h) * 0.7); g.addColorStop(0, '#162033'); g.addColorStop(1, '#0a0e16'); ctx.fillStyle = g; ctx.fillRect(0, 0, st.w, st.h);
      box(L.cx, L.cy, -0.7, L.W, L.H, 0.7, '#1a2230'); // campus slab
    }
    const ground = [proj(0, 0, 0), proj(L.W, 0, 0), proj(L.W, L.H, 0), proj(0, L.H, 0)];
    poly(ground, is2 ? 'rgba(25,50,80,.35)' : '#222b3b', is2 ? 'rgba(150,195,245,.5)' : null, 1.2);
    ctx.save(); ctx.setLineDash([S * 0.5, S * 0.5]); ctx.strokeStyle = is2 ? 'rgba(150,195,245,.18)' : 'rgba(255,255,255,.12)'; ctx.lineWidth = 1.2; ctx.beginPath();
    for (let r = 0; r < L.rows; r++) { const y = cyOfRow(r), a = proj(L.ox - G / 2, y, 0), b = proj(L.W - G / 2, y, 0); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    for (const gx of L.gaps) { const a = proj(gx, L.oy - 0.5, 0), b = proj(gx, L.H - G * 0.5, 0); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    ctx.stroke(); ctx.restore();

    // ---- rooms: floor, walls, desks, props
    const pulse = 0.5 + 0.5 * Math.sin(t / 260), arrivals = new Set(st.missions.map((m) => m.to));
    for (const r of L.rooms.values()) {
      const st_ = r.node?.status || 'idle', off = r.off, base = off ? '#222833' : r.cto ? '#3a3320' : hslHex(r.hue, 0.28, 0.27), wallC = off ? '#3b4352' : r.cto ? '#8a7a3c' : hslHex(r.hue, 0.22, 0.46), accent = off ? '#4a5262' : r.cto ? '#ffcc55' : hslHex(r.hue, 0.7, 0.62);
      const fl = [proj(r.x, r.y, 0), proj(r.x + r.w, r.y, 0), proj(r.x + r.w, r.y + r.d, 0), proj(r.x, r.y + r.d, 0)];
      poly(fl, is2 ? (off ? 'rgba(80,90,110,.12)' : 'rgba(70,120,190,.16)') : base, null);
      ctx.beginPath(); for (let x = 1; x < r.w; x++) { const a = proj(r.x + x, r.y, 0), b = proj(r.x + x, r.y + r.d, 0); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); } for (let y = 1; y < r.d; y++) { const a = proj(r.x, r.y + y, 0), b = proj(r.x + r.w, r.y + y, 0); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
      ctx.strokeStyle = is2 ? 'rgba(130,180,240,.08)' : 'rgba(255,255,255,.05)'; ctx.lineWidth = 1; ctx.stroke();
      if (!off && (st_ === 'running' || st_ === 'error')) poly(fl, null, COLORS[st_] + (st_ === 'running' ? '88' : 'cc'), 2);
      if (st.sel === r.id) poly(fl, 'rgba(255,255,255,.07)', '#fff', 2);
      st.polys.push({ id: r.id, pts: fl });
      const door = [proj(r.doorX - 0.8, r.y + r.d, 0), proj(r.doorX + 0.8, r.y + r.d, 0), proj(r.doorX + 0.8, r.y + r.d + 0.5, 0), proj(r.doorX - 0.8, r.y + r.d + 0.5, 0)];
      poly(door, arrivals.has(r.id) ? `rgba(255,184,77,${0.35 + pulse * 0.5})` : (off ? 'rgba(90,100,120,.4)' : 'rgba(255,204,85,.35)'), null);
      // walls (segments of <=2 units so the painter's sort stays correct). South wall has the door gap.
      const segs = [], seg = (x0, y0, x1, y1, nx, ny) => { const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(len / 2)); for (let i = 0; i < n; i++) { const a = i / n, b = (i + 1) / n; segs.push([x0 + (x1 - x0) * (a + b) / 2, y0 + (y1 - y0) * (a + b) / 2, Math.abs(x1 - x0) * (b - a) || WT, Math.abs(y1 - y0) * (b - a) || WT, nx, ny]); } };
      seg(r.x - WT, r.y - WT / 2, r.x + r.w + WT, r.y - WT / 2, 0, -1);
      seg(r.x - WT / 2, r.y, r.x - WT / 2, r.y + r.d, -1, 0); seg(r.x + r.w + WT / 2, r.y, r.x + r.w + WT / 2, r.y + r.d, 1, 0);
      seg(r.x - WT, r.y + r.d + WT / 2, r.doorX - 0.8, r.y + r.d + WT / 2, 0, 1); seg(r.doorX + 0.8, r.y + r.d + WT / 2, r.x + r.w + WT, r.y + r.d + WT / 2, 0, 1);
      for (const [sx, sy, sw, sd, nx, ny] of segs) {
        const tall = !faceFront(nx, ny), h = is2 ? 0 : tall ? WALL_H : LOW_H;
        add(proj(sx, sy, h / 2).n, () => box(sx, sy, 0, sw, sd, h, wallC, 0, is2 ? ['#8fb8e8', '#cfe3fb'] : 'wall'));
      }
      // sign on whichever of the north/south walls faces away from the camera
      const north = faceFront(0, 1), sy2 = north ? r.y - WT : r.y + r.d + WT * 1.2, sz = is2 ? 0 : 1.45;
      const label = r.cto ? 'CTO Office' : r.node?.label || r.id, sub = r.cto ? r.node?.sub : off ? 'off' : null;
      if (is2) over.push(() => { const p = proj(r.x, r.y - 0.25, 0), fs = Math.max(10, S * 0.42); text(label, p.x, p.y, off ? '#5d6678' : '#cfe3fb', fs, true, 'left'); if (sub) text(sub, p.x + ctx.measureText(label).width + 8, p.y, off ? '#4a5262' : '#ffcc55', fs * 0.85, false, 'left'); });
      else over.push(() => { const p = proj(r.cx, sy2, sz), fs = Math.max(9, Math.min(15, S * 0.5 * p.k)); ctx.font = `700 ${fs}px "Segoe UI", sans-serif`; const w = ctx.measureText(label).width + fs * 1.6;
        ctx.fillStyle = off ? 'rgba(30,36,46,.92)' : 'rgba(8,11,18,.88)'; roundRect(p.x - w / 2, p.y - fs, w, fs * (sub ? 2.3 : 1.7), 4); ctx.fill(); ctx.strokeStyle = accent; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = COLORS[st_] || accent; ctx.beginPath(); ctx.arc(p.x - w / 2 + fs * 0.6, p.y - fs * 0.15, fs * 0.22, 0, 6.3); ctx.fill(); text(label, p.x + fs * 0.35, p.y + fs * 0.2, off ? '#6b7385' : '#eef2f8', fs, true);
        if (sub) text(sub, p.x, p.y + fs * 1.3, off ? '#586072' : accent, fs * 0.8); });
      if (off) continue;
      // props: whiteboard on the north wall, bookshelf on the west wall, plant, and the CTO furniture
      if (!is2) { add(proj(r.x + 1.5, r.y + 0.2, 1).n, () => box(r.x + 2.3, r.y + 0.1, 0.8, 2.4, 0.06, 0.9, '#e8edf5')); add(proj(r.x + 0.4, r.y + 3.5, 0.7).n, () => box(r.x + 0.35, r.y + r.d / 2 + 0.2, 0, 0.5, 1.8, 1.4, '#5b4632'));
        add(proj(r.x + r.w - 0.6, r.y + r.d - 0.8, 0.5).n, () => { box(r.x + r.w - 0.7, r.y + r.d - 0.9, 0, 0.35, 0.35, 0.35, '#7a4b2a'); const p = proj(r.x + r.w - 0.7, r.y + r.d - 0.9, 0.9); ctx.fillStyle = '#3fae62'; ctx.beginPath(); ctx.arc(p.x, p.y, S * 0.3 * p.k, 0, 6.3); ctx.fill(); ctx.fillStyle = '#58c97b'; ctx.beginPath(); ctx.arc(p.x - 2, p.y - 3, S * 0.2 * p.k, 0, 6.3); ctx.fill(); }); }
      else { box(r.x + 2.3, r.y + 0.6, 0, 2, 0.4, 0, '#fff'); }
      if (r.cto) {
        add(proj(r.cx, r.y + 1.7, 0.4).n, () => box(r.cx, r.y + 1.7, 0, 3.2, 1.2, 0.75, '#6b4a2a')); add(proj(r.cx, r.y + 1.3, 1).n, () => { box(r.cx, r.y + 1.3, 0.75, 1.2, 0.1, 0.8, '#10141c'); box(r.cx, r.y + 1.36, 0.82, 1.05, 0.05, 0.62, st_ === 'waiting' ? (pulse > 0.5 ? '#ffb84d' : '#c98a2a') : '#3ddc97'); });
        add(proj(r.cx - 8, r.y + 3, 0.3).n, () => box(r.cx - 8, r.y + 3.2, 0, 4, 1.5, 0.45, '#8a3b3b')); add(proj(r.cx + 8, r.y + 3, 0.3).n, () => box(r.cx + 8, r.y + 3.2, 0, 4, 1.5, 0.45, '#2f4f7a'));
        add(proj(r.cx + 3.2, r.y + 1.7, 0.4).n, () => box(r.cx + 3.4, r.y + 1.9, 0, 1.6, 0.9, 0.6, '#3b4658', 0, ['rgba(255,184,77,.35)', '#ffb84d']));
      }
      for (const d of r.desks) {
        if (r.cto) continue; const a = d.owner, working = statusOf(a) === 'running';
        add(proj(d.x, d.y, 0.4).n, () => box(d.x, d.y, 0, 1.5, 0.75, 0.55, '#7b6648', 0, ['rgba(120,170,230,.12)', 'rgba(150,195,245,.6)']));
        if (!is2) { add(proj(d.x, d.y - 0.15, 0.9).n, () => { box(d.x, d.y - 0.18, 0.55, 0.7, 0.08, 0.5, '#0d1118'); box(d.x, d.y - 0.12, 0.62, 0.6, 0.04, 0.36, working ? (Math.sin(t / 120 + d.x) > 0 ? '#3ddc97' : '#7af0c0') : '#1d2736'); });
          add(proj(d.seat.x, d.seat.y + 0.15, 0.3).n, () => box(d.seat.x, d.seat.y + 0.2, 0, 0.55, 0.5, 0.28, '#2a3342')); }
      }
    }
    // ---- characters
    const nodes = snap.nodes;
    for (const n of nodes) {
      if (n.kind !== 'agent' && n.kind !== 'cto') continue; const e = st.ents.get(n.kind === 'cto' ? 'cto' : n.id); if (!e) continue;
      const room = n.kind === 'cto' ? L.rooms.get('cto') : L.rooms.get('dept:' + n.department); if (room?.off) continue;
      const seated = !e.moving && !e.path.length && e.state === 'home' && (n.status === 'running' || n.kind === 'cto') && Math.hypot(e.x - e.home.x, e.y - e.home.y) < 0.05;
      const col = n.kind === 'cto' ? '#ffcc55' : COLORS[n.status] || COLORS.idle, bob = e.moving ? Math.abs(Math.sin(e.walk * 3.2)) : 0;
      const issue = st.issueOf.get(n.id), carry = e.carry || (issue ? COLORS.running : null), foot = proj(e.x, e.y, 0), head = proj(e.x, e.y, seated ? 1.35 : 1.7);
      // soft floor shadow / status glow
      if (!is2) { ctx.fillStyle = 'rgba(0,0,0,.32)'; ctx.beginPath(); ctx.ellipse(foot.x, foot.y, S * 0.34 * foot.k, S * 0.34 * foot.k * st.cam.sp * 0.8, 0, 0, 6.3); ctx.fill(); }
      if (n.status === 'running') { ctx.fillStyle = col + (is2 ? '22' : '30'); ctx.beginPath(); ctx.ellipse(foot.x, foot.y, S * (0.7 + pulse * 0.15) * foot.k, S * (0.7 + pulse * 0.15) * foot.k * Math.max(0.4, st.cam.sp * 0.8), 0, 0, 6.3); ctx.fill(); }
      const hitR = Math.max(8, S * 0.7 * foot.k); st.hits.push({ id: n.id, x: head.x, y: (foot.y + head.y) / 2, r: hitR });
      const sc = { ...head, foot }; st.screen.set(n.id, { x: head.x, y: head.y, k: foot.k, depth: foot.n, r: hitR });
      if (is2) over.push(() => { const r = Math.max(5, S * 0.4 * foot.k); ctx.beginPath(); ctx.arc(foot.x, foot.y, r, 0, 6.3); ctx.fillStyle = col; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#0c1a2b'; ctx.stroke(); });
      else if (mode === '25d') add(foot.n, () => drawFigure25(e, n, foot, S, col, seated, bob));
      else drawFigure3(e, n, col, seated, bob, add);
      over.push(() => agentOverlay(n, e, sc, S, col, carry, issue, seated, t));
    }
    // cards (approval envelopes) fly to the CTO inbox
    for (const n of nodes) if (n.kind === 'card') {
      const e = st.ents.get(n.id), c = L.rooms.get('cto'); if (!e) continue; const p = proj(e.x, e.y, 1.0 + Math.sin(t / 300 + e.seed * 6) * 0.12), r = Math.max(9, S * 0.45 * p.k);
      st.screen.set(n.id, { x: p.x, y: p.y, k: p.k, depth: p.n, r }); st.hits.push({ id: n.id, x: p.x, y: p.y, r });
      over.push(() => { ctx.fillStyle = `rgba(255,184,77,${0.18 + pulse * 0.2})`; ctx.beginPath(); ctx.arc(p.x, p.y, r * 1.5, 0, 6.3); ctx.fill(); ctx.fillStyle = '#fff3d6'; roundRect(p.x - r * 0.7, p.y - r * 0.5, r * 1.4, r, 2); ctx.fill(); ctx.strokeStyle = '#ffb84d'; ctx.lineWidth = 1.6; ctx.stroke(); ctx.beginPath(); ctx.moveTo(p.x - r * 0.7, p.y - r * 0.5); ctx.lineTo(p.x, p.y); ctx.lineTo(p.x + r * 0.7, p.y - r * 0.5); ctx.stroke(); if (st.sel === n.id || st.hover === n.id) pill(n.label, p.x, p.y - r - 6, '#ffb84d', 10); });
    }
    items.sort((a, b) => a.n - b.n); for (const it of items) it.f(); for (const f of over) f();
    // screen entries for rooms / issues / anything not already set
    for (const n of nodes) if (!st.screen.has(n.id)) {
      if (n.kind === 'issue') { const ag = st.nodes.get([...snap.edges].find((e) => e.kind === 'works' && e.from === n.id)?.to), a = ag && st.screen.get(ag.id); if (a) { st.screen.set(n.id, { x: a.x + 10, y: a.y - 14, k: a.k, depth: a.depth, r: 8 }); continue; } }
      const r = L.rooms.get(n.kind === 'cto' ? 'cto' : n.id), p = r ? proj(r.cx, r.y + r.d / 2, 0) : proj(L.cx, L.cy, 0); st.screen.set(n.id, { x: p.x, y: p.y, k: p.k, depth: p.n, r: 10 });
    }
    if (st.hover && st.mouse) { const n = st.nodes.get(st.hover); if (n) tip([n.label, n.sub, n.account ? `account: ${n.account}` : null, n.status].filter(Boolean), st.mouse.x + 14, st.mouse.y + 14); }
  }

  // ---- 2.5D figure: shadow-less stylised person built from canvas shapes, scale f = S/20
  function drawFigure25(e, n, p, S, col, seated, bob) {
    const f = S * p.k / 15.5, x = p.x + (e.moving ? Math.sin(e.walk * 3.2) * 0.6 * f : 0), y = p.y, sw = Math.sin(e.walk * 3.2) * 3.2 * f, skin = SKIN[hash(n.id) * SKIN.length | 0], hair = HAIR[hash(n.id + 'h') * HAIR.length | 0];
    const lift = bob * 2.2 * f, bodyY = y - (seated ? 15 : 19) * f - lift, facing = (Math.cos(e.hd) * camVec(e.x, e.y, 0)[0] + Math.sin(e.hd) * camVec(e.x, e.y, 0)[1]) > 0, boss = n.kind === 'cto';
    if (!seated) { ctx.strokeStyle = '#1f2635'; ctx.lineWidth = 3.4 * f; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x - 2 * f, y - 8 * f - lift); ctx.lineTo(x - 2 * f + sw, y); ctx.moveTo(x + 2 * f, y - 8 * f - lift); ctx.lineTo(x + 2 * f - sw, y); ctx.stroke(); }
    const typing = seated && n.kind === 'agent' ? Math.sin(performance.now() / 70) * 1.4 * f : 0;
    ctx.fillStyle = col; roundRect(x - 4.8 * f, bodyY, 9.6 * f, 11 * f, 3 * f); ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,.3)'; ctx.lineWidth = 1; ctx.stroke();
    if (boss) { ctx.fillStyle = '#fff'; ctx.fillRect(x - 0.9 * f, bodyY + 1 * f, 1.8 * f, 7 * f); }
    ctx.fillStyle = skin; ctx.beginPath(); // arms / hands
    if (seated) { ctx.arc(x - 5 * f, bodyY + 2 * f + typing, 1.7 * f, 0, 6.3); ctx.arc(x + 5 * f, bodyY + 2 * f - typing, 1.7 * f, 0, 6.3); } else { ctx.arc(x - 5.6 * f, bodyY + 8 * f - sw * 0.5, 1.6 * f, 0, 6.3); ctx.arc(x + 5.6 * f, bodyY + 8 * f + sw * 0.5, 1.6 * f, 0, 6.3); } ctx.fill();
    const hy = bodyY - 4.2 * f; ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(x, hy, 4.4 * f, 0, 6.3); ctx.fill();
    ctx.fillStyle = hair; ctx.beginPath(); if (facing) ctx.arc(x, hy, 4.5 * f, Math.PI * 1.02, Math.PI * 1.98); else ctx.arc(x, hy, 4.6 * f, 0, 6.3); ctx.fill();
    if (facing) { ctx.fillStyle = '#1b1f2a'; ctx.fillRect(x - 2.2 * f, hy, 1.2 * f, 1.5 * f); ctx.fillRect(x + 1 * f, hy, 1.2 * f, 1.5 * f); }
    if (boss) { ctx.fillStyle = '#ffcc55'; ctx.beginPath(); ctx.moveTo(x - 3 * f, hy - 4 * f); ctx.lineTo(x - 2 * f, hy - 7 * f); ctx.lineTo(x, hy - 5 * f); ctx.lineTo(x + 2 * f, hy - 7 * f); ctx.lineTo(x + 3 * f, hy - 4 * f); ctx.fill(); }
  }
  // ---- 3D figure: low-poly boxes (legs, torso, arms, head) oriented along the heading
  function drawFigure3(e, n, col, seated, bob, add) {
    const a = e.hd, fx = Math.cos(a), fy = Math.sin(a), sx = -fy, sy = fx, sw = Math.sin(e.walk * 3.2) * 0.2, skin = SKIN[hash(n.id) * SKIN.length | 0], hair = HAIR[hash(n.id + 'h') * HAIR.length | 0], lift = bob * 0.05, zt = seated ? 0.45 : 0.68, boss = n.kind === 'cto';
    const part = (ox, oy, z, w, d, h, c) => { const px = e.x + fx * ox + sx * oy, py = e.y + fy * ox + sy * oy; add(proj(px, py, z + h / 2).n + 0.01, () => box(px, py, z + lift, w, d, h, c, a)); };
    const typing = seated && n.kind === 'agent' ? Math.sin(performance.now() / 70) * 0.06 : 0;
    if (seated) { part(0.25, -0.12, 0.28, 0.45, 0.17, 0.17, '#1f2635'); part(0.25, 0.12, 0.28, 0.45, 0.17, 0.17, '#1f2635'); }
    else { part(sw, -0.12, 0, 0.17, 0.17, 0.68, '#1f2635'); part(-sw, 0.12, 0, 0.17, 0.17, 0.68, '#1f2635'); }
    part(0, 0, zt, 0.28, 0.5, 0.6, col);
    part(seated ? 0.3 + typing : -sw * 0.6, -0.33, zt + (seated ? 0.1 : 0.12), seated ? 0.4 : 0.13, 0.13, seated ? 0.13 : 0.46, skin); part(seated ? 0.3 - typing : sw * 0.6, 0.33, zt + (seated ? 0.1 : 0.12), seated ? 0.4 : 0.13, 0.13, seated ? 0.13 : 0.46, skin);
    part(0, 0, zt + 0.6, 0.34, 0.34, 0.34, skin); part(-0.03, 0, zt + 0.84, 0.38, 0.38, 0.12, hair); if (boss) part(0, 0, zt + 0.96, 0.3, 0.3, 0.12, '#ffcc55');
  }
  // ---- screen-space extras above a character: name tag, alert/wait bubble, carried token, issue label
  function agentOverlay(n, e, p, S, col, carry, issue, seated, t) {
    const f = S * p.k / 15.5, top = p.y - (seated ? 6 : 4) * f, sel = st.sel === n.id, hov = st.hover === n.id;
    if (st.mode === '2d' && !sel && !hov && st.cam.zoom < 0.9) return;
    const fs = Math.max(8, Math.min(12, 8.2 * Math.sqrt(f) + 0.5));
    if (carry && st.mode !== '2d') { const tx = p.x + 8 * f, ty = p.foot ? p.y - 4 * f : p.y; ctx.fillStyle = carry; ctx.shadowColor = carry; ctx.shadowBlur = 8; roundRect(tx - 3 * f, ty - 3 * f, 6.4 * f, 7.6 * f, 1.5 * f); ctx.fill(); ctx.shadowBlur = 0; ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillRect(tx - 1.6 * f, ty - 1.3 * f, 3.6 * f, 0.9 * f); ctx.fillRect(tx - 1.6 * f, ty + 0.9 * f, 3.6 * f, 0.9 * f); }
    if (n.status === 'error') { const by = top - 9 * f - Math.abs(Math.sin(t / 200)) * 3 * f; ctx.fillStyle = '#ff5d6c'; ctx.beginPath(); ctx.moveTo(p.x, by - 7 * f); ctx.lineTo(p.x + 5.5 * f, by + 3 * f); ctx.lineTo(p.x - 5.5 * f, by + 3 * f); ctx.closePath(); ctx.fill(); text('!', p.x, by + 2.2 * f, '#fff', Math.max(8, 8 * f), true); }
    else if (n.status === 'waiting') { ctx.fillStyle = '#ffb84d'; for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(p.x + (i - 1) * 3.4 * f, top - 10 * f - Math.sin(t / 220 + i) * 1.5 * f, 1.3 * f, 0, 6.3); ctx.fill(); } }
    if (issue) { const m = st.nodes.get(issue); pill(m?.label || 'issue', p.x, top - 11 * f - (n.status === 'error' ? 10 * f : 0), COLORS.running, fs - 1, 'rgba(10,40,28,.85)'); }
    const crowded = (st.lay.rooms.get('dept:' + n.department)?.agents.length || 0) > 3, lab0 = n.kind === 'cto' ? 'CTO' : n.label, label = lab0.length > (crowded ? 10 : 16) ? lab0.slice(0, crowded ? 9 : 15) + '\u2026' : lab0, below = (p.foot ? p.foot.y : p.y) + fs + 3;
    pill(label, p.x, below, sel || hov ? '#fff' : n.kind === 'cto' ? '#ffcc55' : '#c8cfdb', fs, sel ? 'rgba(60,90,160,.9)' : undefined);
    if (sel || hov) { ctx.beginPath(); ctx.arc(p.x, (p.y + (p.foot ? p.foot.y : p.y)) / 2, Math.max(10, S * 0.7 * p.k), 0, 6.3); ctx.lineWidth = 2; ctx.strokeStyle = sel ? '#fff' : 'rgba(255,255,255,.5)'; ctx.stroke(); }
  }
  function tip(lines, x, y) {
    ctx.font = '12px "Segoe UI", sans-serif'; const w = Math.max(...lines.map((l) => ctx.measureText(String(l).slice(0, 60)).width)) + 16, h = lines.length * 16 + 10;
    x = Math.min(x, st.w - w - 8); ctx.fillStyle = 'rgba(10,13,19,.95)'; ctx.strokeStyle = '#2a3344'; roundRect(x, y, w, h, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#e6e9ef'; ctx.textAlign = 'left'; lines.forEach((l, i) => ctx.fillText(String(l).slice(0, 60), x + 8, y + 17 + i * 16));
  }

  // ---------------------------------------------------------------- loop, input
  function resize() { st.dpr = window.devicePixelRatio || 1; st.w = canvas.clientWidth; st.h = canvas.clientHeight; st.padR = st.w > 1000 ? 230 : 0; st.cx0 = (st.w - st.padR) / 2; canvas.width = Math.round(st.w * st.dpr); canvas.height = Math.round(st.h * st.dpr); fitCamera(); }
  new ResizeObserver(resize).observe(canvas); resize();
  function setMode(m, initial) { st.mode = m; st.cam = { ...PRESETS[m], zoom: initial ? Number(QS.get('zoom')) || 1 : 1, panX: initial ? Number(QS.get('px')) || 0 : 0, panY: initial ? Number(QS.get('py')) || 0 : 0 }; trig(); fitCamera(); }
  function select(id) { st.sel = id; }
  function frame(t) {
    if (canvas.clientWidth !== st.w || canvas.clientHeight !== st.h) resize(); // belt and braces next to the ResizeObserver (hidden tab -> 0x0)
    const dt = Math.min(0.05, (t - (st.last || t)) / 1000); st.last = t;
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0); ctx.clearRect(0, 0, st.w, st.h);
    if (st.snap && st.lay) { const t0 = performance.now(); try { trig(); if (!st.warmed) { st.warmed = true; for (let i = 0; i < (Number(QS.get('warm')) || 0) * 30; i++) update(1 / 30); } update(dt); draw(t); handlers.onFrame?.(st.screen); if (QS.get('perf')) { const d = performance.now() - t0; st.ms = (st.ms || d) * 0.95 + d * 0.05; document.title = 'gfx ' + st.ms.toFixed(2) + 'ms'; } } catch (err) { ctx.fillStyle = '#ff5d6c'; ctx.font = '12px monospace'; ctx.fillText('render error: ' + (err.stack || err).toString().split('\n').slice(0, 3).join(' | '), 12, 24); } }
    requestAnimationFrame(frame);
  }
  const inPoly = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if ((pts[i].y > y) !== (pts[j].y > y) && x < (pts[j].x - pts[i].x) * (y - pts[i].y) / (pts[j].y - pts[i].y) + pts[i].x) c = !c; return c; };
  function pick(x, y) { // characters/cards first (nearest), then room floors
    let best = null, bd = 1e9; for (const h of st.hits) { const d = Math.hypot(h.x - x, h.y - y); if (d <= h.r + 3 && d < bd) { best = h.id; bd = d; } }
    if (best) return best; for (const r of st.polys) if (inPoly(r.pts, x, y)) return r.id; return null;
  }
  canvas.addEventListener('mousedown', (e) => { st.drag = { x: e.clientX, y: e.clientY, moved: false, pan: st.mode !== '3d' || e.shiftKey }; canvas.classList.add('drag'); });
  window.addEventListener('mouseup', (e) => {
    canvas.classList.remove('drag');
    if (st.drag && !st.drag.moved) { const r = canvas.getBoundingClientRect(); const id = pick(e.clientX - r.left, e.clientY - r.top); st.sel = id; handlers.onSelect?.(id); }
    st.drag = null;
  });
  window.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (st.drag) {
      const dx = e.clientX - st.drag.x, dy = e.clientY - st.drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) st.drag.moved = true;
      if (st.drag.moved) { if (st.drag.pan) { st.cam.panX += dx; st.cam.panY += dy; } else { st.cam.yaw += dx * 0.008; st.cam.pitch = Math.max(0.2, Math.min(1.45, st.cam.pitch + dy * 0.006)); } st.drag.x = e.clientX; st.drag.y = e.clientY; }
    }
    st.mouse = { x, y }; st.hover = (x >= 0 && y >= 0 && x <= st.w && y <= st.h && !st.drag) ? pick(x, y) : null;
  });
  canvas.addEventListener('wheel', (e) => { // zoom toward the cursor
    e.preventDefault(); const c = st.cam, r = canvas.getBoundingClientRect(), nz = Math.max(0.4, Math.min(4, c.zoom * (e.deltaY < 0 ? 1.12 : 0.89))), k = nz / c.zoom;
    const mx = e.clientX - r.left - st.cx0, my = e.clientY - r.top - st.h / 2; c.panX = mx - k * (mx - c.panX); c.panY = my - k * (my - c.panY); c.zoom = nz;
  }, { passive: false });
  canvas.addEventListener('dblclick', () => setMode(st.mode));
  if (QS.get('zoom')) st.initialCam = true;

  trig(); requestAnimationFrame(frame);
  return { setSnapshot, setMode, select, get mode() { return st.mode; } };
}
