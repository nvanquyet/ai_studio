import { at, type Forecast } from './forecast.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface GanttRow { id: string; title: string; department: string; status: string }

/**
 * Self-contained HTML timeline of a forecast (no scripts, no external requests). All text is escaped because task titles
 * come from agents and outside sources. Critical-path bars are highlighted.
 */
export function renderGanttHtml(f: Forecast, rows: readonly GanttRow[], now: Date, title = 'Forecast'): string {
  const meta = new Map(rows.map((r) => [r.id, r]));
  const span = Math.max(f.totalHours, 1);
  const fmt = (h: number) => at(now, h).toISOString().slice(0, 16).replace('T', ' ');
  const bars = f.tasks.map((t) => {
    const m = meta.get(t.id);
    const left = (t.startHour / span) * 100; const width = Math.max(((t.endHour - t.startHour) / span) * 100, 0.8);
    return `<tr><td class="id">${esc(t.id)}</td><td class="ti">${esc(m?.title ?? '')}<small>${esc(t.department)} · ${esc(m?.status ?? '')}</small></td>` +
      `<td class="bar"><div class="track"><div class="b${t.critical ? ' crit' : ''}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${esc(fmt(t.startHour))} → ${esc(fmt(t.endHour))}"></div></div></td>` +
      `<td class="eta">${esc(fmt(t.endHour))}</td></tr>`;
  }).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#1f2937}h1{font-size:20px}table{border-collapse:collapse;width:100%}td{padding:6px 8px;border-bottom:1px solid #e5e7eb;vertical-align:middle}
.id{font-family:ui-monospace,monospace;white-space:nowrap}.ti small{display:block;color:#6b7280}.bar{width:50%}.track{position:relative;height:14px;background:#f3f4f6;border-radius:7px}
.b{position:absolute;top:0;height:14px;background:#60a5fa;border-radius:7px}.b.crit{background:#ef4444}.eta{white-space:nowrap;color:#374151;font-variant-numeric:tabular-nums}.sum{margin:8px 0 16px;color:#374151}</style></head><body>
<h1>${esc(title)}</h1>
<p class="sum">Finish: <b>${esc(fmt(f.totalHours))}</b> (${f.totalHours.toFixed(1)} h from ${esc(now.toISOString().slice(0, 16).replace('T', ' '))}). Critical path (red): ${esc(f.criticalPath.join(' → ') || 'none')}.${f.warnings.length ? ' Warnings: ' + esc(f.warnings.join('; ')) : ''}</p>
<table><tbody>
${bars}
</tbody></table></body></html>`;
}
