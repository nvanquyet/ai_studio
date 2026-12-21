/**
 * What a Master Brief and a GDD must contain before the studio may plan from them. Pure.
 *
 * Why: a vague input is the root of most wasted runs. The CTO fills every gap with "design" items (documents), reviewers have
 * nothing measurable to check, and nothing tells the flow when the game is done. Each required section below closes one of
 * those gaps. Headings are matched by keyword (English or Vietnamese), so any heading style works: "## Core loop", "### Vòng lặp".
 * Templates with every section: config/templates/layout/design/MASTER_BRIEF.md and GDD.md.
 */
export interface InputItem { doc: 'brief' | 'gdd'; id: string; title: string; ok: boolean; level: 'error' | 'warn'; hint: string }
export interface InputReport { ok: boolean; items: InputItem[]; missing: InputItem[] }

interface Rule { id: string; title: string; keys: string[]; level: 'error' | 'warn'; hint: string; check?: (body: string) => string | null }

const BRIEF: Rule[] = [
  { id: 'game', title: 'Game', keys: ['game', 'pitch', 'overview', 'trò chơi', 'tổng quan', 'giới thiệu'], level: 'error', hint: 'One paragraph: what the game is, who plays it, why it is fun.' },
  { id: 'platform', title: 'Platform & engine', keys: ['platform', 'engine', 'nền tảng', 'công nghệ'], level: 'error', hint: 'Target platforms, engine and exact version (e.g. Unity 6000.3.23f1, Android + iOS, portrait).',
    check: (b) => /\d/.test(b) ? null : 'name the exact engine version' },
  { id: 'scope', title: 'Scope of this run', keys: ['scope', 'phạm vi', 'mục tiêu'], level: 'error', hint: 'What this run must deliver, e.g. "a vertical slice: one level playable start to end".' },
  { id: 'out', title: 'Out of scope', keys: ['out of scope', 'not in scope', 'ngoài phạm vi', 'không làm'], level: 'error', hint: 'What the studio must NOT build now (stops invented work).' },
  { id: 'done', title: 'Definition of done', keys: ['definition of done', 'done', 'hoàn thành', 'nghiệm thu tổng'], level: 'error', hint: 'Checkable by a command: tests green, playthrough wins a level, N screenshots.' },
];
const GDD: Rule[] = [
  { id: 'loop', title: 'Core loop', keys: ['core loop', 'gameplay loop', 'vòng lặp', 'lối chơi'], level: 'error', hint: 'The loop step by step: input -> result -> reward -> repeat.' },
  { id: 'rules', title: 'Rules & numbers', keys: ['rule', 'mechanic', 'luật', 'cơ chế', 'tuning', 'thông số', 'parameter', 'balance'], level: 'error', hint: 'Every rule with its numbers (times, scores, HP, rates) as named tuning values.',
    check: (b) => /\d/.test(b) ? null : 'give the numbers (named tuning values)' },
  { id: 'winlose', title: 'Win / lose', keys: ['win', 'lose', 'thắng', 'thua', 'kết thúc', 'end condition', 'fail'], level: 'error', hint: 'How a level or a match ends, for both outcomes.' },
  { id: 'controls', title: 'Controls', keys: ['control', 'input', 'điều khiển', 'thao tác'], level: 'error', hint: 'Every input (tap, drag, key, pad) and what it does.' },
  { id: 'screens', title: 'Screens & UI', keys: ['screen', 'ui', 'hud', 'màn hình', 'giao diện'], level: 'error', hint: 'Each screen and the elements on it (HUD, menus, popups).' },
  { id: 'content', title: 'Content list', keys: ['content', 'asset', 'nội dung', 'danh sách', 'tài nguyên'], level: 'error', hint: 'Counted list: N levels, N characters, N props, N UI screens. Nothing outside it gets made.',
    check: (b) => /\d/.test(b) ? null : 'count every kind of content' },
  { id: 'acceptance', title: 'Acceptance criteria', keys: ['acceptance', 'nghiệm thu', 'tiêu chí', 'criteria'], level: 'error', hint: 'At least 3 checkable criteria (Given / When / Then, or AC-1 ...). Reviewers judge against these.',
    check: (b) => (b.match(/^\s*(?:[-*]|\d+[.)])\s+\S/gm)?.length ?? 0) >= 3 ? null : 'list at least 3 criteria' },
  { id: 'milestones', title: 'Milestones', keys: ['milestone', 'slice', 'cột mốc', 'giai đoạn', 'phase'], level: 'error', hint: 'Each milestone is a playable build with what a human sees, not a document.' },
  { id: 'art', title: 'Art direction', keys: ['art', 'visual', 'style', 'hình ảnh', 'phong cách', 'mỹ thuật'], level: 'warn', hint: 'Style words plus reference image paths (Modeling/References/...). Needed when 2D/3D lanes are on.' },
  { id: 'audio', title: 'Audio', keys: ['audio', 'sound', 'âm thanh'], level: 'warn', hint: 'Optional: what needs sound. Leave out if none.' },
];

/** Headings of a markdown text with the body under each (until the next heading of the same or a higher level). */
export function sections(md: string): { title: string; level: number; body: string }[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const heads = lines.flatMap((l, i) => { const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l); return m ? [{ i, level: m[1]!.length, title: m[2]!.trim() }] : []; });
  return heads.map((h, k) => {
    const end = heads.slice(k + 1).find((n) => n.level <= h.level)?.i ?? lines.length;
    return { title: h.title, level: h.level, body: lines.slice(h.i + 1, end).join('\n').trim() };
  });
}

const norm = (s: string) => s.toLowerCase().normalize('NFC');
function evaluate(doc: 'brief' | 'gdd', md: string, rules: Rule[]): InputItem[] {
  const secs = sections(md);
  return rules.map((r) => {
    // Short keys ("ui", "art", "win") must be whole words: "Build" is not "ui", "Start" is not "art".
    const has = (t: string, k: string) => k.length <= 3 ? new RegExp(`(^|[^\\p{L}])${k}([^\\p{L}]|$)`, 'u').test(t) : t.includes(k);
    const hit = secs.filter((s) => r.keys.some((k) => has(norm(s.title), k)));
    const body = hit.map((s) => s.body).join('\n');
    let ok = hit.length > 0 && body.replace(/\s+/g, ' ').length >= 15;
    let hint = r.hint;
    if (ok && /\bTODO\b/.test(body)) { ok = false; hint = 'still the template text (TODO): ' + r.hint; }
    if (ok && r.check) { const why = r.check(body); if (why) { ok = false; hint = why + ': ' + r.hint; } }
    if (!hit.length) hint = `add a "${r.title}" section: ${r.hint}`;
    return { doc, id: r.id, title: r.title, ok, level: r.level, hint };
  });
}

export function checkInput(input: { brief: string; gdd: string }): InputReport {
  const items = [...evaluate('brief', input.brief ?? '', BRIEF), ...evaluate('gdd', input.gdd ?? '', GDD)];
  const missing = items.filter((i) => !i.ok);
  return { ok: !missing.some((i) => i.level === 'error'), items, missing };
}

/** One line per missing section, for refusals and logs. */
export const describeMissing = (r: InputReport) => r.missing.filter((i) => i.level === 'error').map((i) => `${i.doc === 'brief' ? 'Master Brief' : 'GDD'} · ${i.title}: ${i.hint}`);
