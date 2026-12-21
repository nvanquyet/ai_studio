import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Local files for the console: a folder/file browser (the browser cannot give absolute paths, so the console lists them itself;
 * it binds to 127.0.0.1, so this is the user's own disk), streamed uploads (drag and drop), and text out of a GDD (md, txt, pdf, docx).
 */
export interface DirListing { path: string | null; parent: string | null; dirs: string[]; files: { name: string; bytes: number }[]; places: { label: string; path: string }[] }

export function listDir(dir: string | null, exts: readonly string[] = [], places: { label: string; path: string }[] = []): DirListing {
  const base = [{ label: 'Home', path: os.homedir() }, ...places];
  if (!dir) {
    const drives = process.platform === 'win32'
      ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => d + ':\\').filter((d) => { try { return existsSync(d); } catch { return false; } })
      : ['/'];
    return { path: null, parent: null, dirs: drives, files: [], places: base };
  }
  const abs = path.resolve(dir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw Error('not a folder: ' + abs);
  const dirs: string[] = []; const files: { name: string; bytes: number }[] = [];
  const want = exts.map((e) => e.toLowerCase());
  for (const n of readdirSync(abs)) {
    if (n.startsWith('$') || n === 'System Volume Information') continue;
    try {
      const st = statSync(path.join(abs, n));
      if (st.isDirectory()) dirs.push(n);
      else if (want.length && want.some((e) => n.toLowerCase().endsWith(e))) files.push({ name: n, bytes: st.size });
    } catch { /* unreadable entry */ }
  }
  const up = path.dirname(abs);
  const sort = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  return { path: abs, parent: up === abs ? null : up, dirs: dirs.sort(sort), files: files.sort((a, b) => sort(a.name, b.name)), places: base };
}

const SAFE = /[^A-Za-z0-9._ ()+-]/g;
export const UPLOAD_EXTS = ['.unitypackage', '.tgz', '.md', '.markdown', '.txt', '.pdf', '.docx'];
/** Stream the request body to ${DATA}/uploads/<id>/<name>. Large files (Unity packages) are never held in memory. */
export function saveUpload(req: IncomingMessage, dataDir: string, name: string, maxBytes = 8 * 1024 ** 3): Promise<{ path: string; bytes: number }> {
  const clean = path.basename(name).replace(SAFE, '_').slice(0, 160);
  if (!clean || !UPLOAD_EXTS.some((e) => clean.toLowerCase().endsWith(e))) return Promise.reject(new Error('allowed: ' + UPLOAD_EXTS.join(' ')));
  const dir = path.join(dataDir, 'uploads', randomUUID());
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, clean);
  return new Promise((resolve, reject) => {
    let bytes = 0; const out = createWriteStream(file);
    const fail = (e: Error) => { out.destroy(); rmSync(dir, { recursive: true, force: true }); reject(e); };
    req.on('data', (c: Buffer) => { bytes += c.length; if (bytes > maxBytes) { req.destroy(); fail(new Error('file too large')); } });
    req.on('error', fail); out.on('error', fail);
    out.on('finish', () => resolve({ path: file, bytes }));
    req.pipe(out);
  });
}

export const GDD_EXTS = ['.md', '.markdown', '.txt', '.pdf', '.docx'];
/** The GDD as text, whatever format it came in. The original file is kept next to it in design/gdd/. */
export async function documentText(file: string): Promise<string> {
  const ext = path.extname(file).toLowerCase();
  if (!GDD_EXTS.includes(ext)) throw Error(`GDD must be ${GDD_EXTS.join(', ')} (old .doc: save it as .docx)`);
  if (statSync(file).size > 60 * 1024 * 1024) throw Error('GDD file over 60 MB');
  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(readFileSync(file)));
    const { text } = await extractText(pdf, { mergePages: false });
    return (Array.isArray(text) ? text : [text]).map((t, i) => `<!-- page ${i + 1} -->\n${String(t).trim()}`).join('\n\n');
  }
  if (ext === '.docx') {
    const mammoth = (await import('mammoth')).default;
    // Markdown keeps the headings, so the section check sees "## Core loop" etc.
    const r = await (mammoth as unknown as { convertToMarkdown(i: { path: string }): Promise<{ value: string }> }).convertToMarkdown({ path: file });
    return r.value.replace(/\\([-.#()!_*[\]])/g, '$1');
  }
  return readFileSync(file, 'utf8');
}
