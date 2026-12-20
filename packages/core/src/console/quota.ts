import { execFile } from 'node:child_process';
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AccountsConfig } from '../accounts.js';

interface Window { name: string; remaining: number; reset: string }
const valid = (w: Window) => w.remaining >= 0 && w.remaining <= 100 && Date.parse(w.reset) > Date.now();
export function agyLimits(text: string): Window[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^.*?\t(.+?) Limit Remaining\t([\d.]+)%\t(\S+)$/i.exec(line.trim());
    return m ? [{name: m[1]!, remaining: Number(m[2]), reset: m[3]!}] : [];
  }).filter(valid);
}
export function codexLimits(tail: string): Window[] {
  for (const line of tail.split('\n').reverse()) {
    if (!line.includes('"rate_limits":{')) continue;
    try {
      const data = JSON.parse(line).payload?.rate_limits;
      if (!data?.primary) continue;
      return [data.primary, data.secondary].filter((v) => v?.resets_at).map((v) => ({
        name: v.window_minutes === 10080 ? 'Weekly' : v.window_minutes / 60 + 'h',
        remaining: Math.max(0, 100 - Number(v.used_percent)), reset: new Date(v.resets_at * 1000).toISOString(),
      })).filter(valid);
    } catch { /* partial log line */ }
  }
  return [];
}
function lastLimits(home: string) {
  // Read only a bounded tail of the latest CLI session. No message text leaves this function.
  let dir = path.join(home, 'sessions');
  for (let i=0; i<3; i++) {
    const date = readdirSync(dir).filter((n) => /^\d{2,4}$/.test(n)).sort().at(-1);
    if (!date) return [];
    dir = path.join(dir, date);
  }
  const latest = readdirSync(dir).filter((n) => n.startsWith('rollout-') && n.endsWith('.jsonl'))
    .map((n) => path.join(dir,n)).sort((a,b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!latest) return [];
  const size = statSync(latest).size;
  const buf = Buffer.alloc(Math.min(512000, size));
  const fd = openSync(latest,'r');
  try { readSync(fd, buf, 0, buf.length, size - buf.length); } finally { closeSync(fd); }
  return codexLimits(buf.toString());
}
export function quotaReader() {
  let next = 0;
  let data: Record<string,Window[]> = {};
  return (cfg: AccountsConfig) => {
    if (Date.now() >= next) {
      next = Date.now() + 60000;
      data = {};
      for (const [id, a] of Object.entries(cfg.accounts)) {
        if (a.provider === 'openai' && a.home) {
          try { data[id] = lastLimits(a.home); } catch { /* no CLI usage yet */ }
        }
        if (a.provider === 'antigravity' && a.kind === 'none') {
          execFile('agy', ['usage','--json'], { timeout: 12000, windowsHide: true }, (error, stdout) => {
            try { if (!error) data[id] = agyLimits(JSON.parse(stdout).response); } catch { /* unavailable */ }
          });
        }
      }
    }
    return data;
  };
}
