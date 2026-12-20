import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { parse, parseDocument, type Document, type Scalar, type YAMLMap, type YAMLSeq } from 'yaml';
import { accountSchema, accountsSchema, validateAccounts, type Account, type Catalogs } from '../accounts.js';
import { projectSchema, routeSchema, studioSchema } from '../config.js';
import { localProjectFile, projectFiles, pathVarsFor, collapseVars, expandVars, type PathVars } from '../paths.js';
import { diffLines } from '../ops/changeReport.js';

/** Config files, abstracted so the editor is testable without a disk. Paths are relative to the config directory. */
export interface ConfigIo {
  read(rel: string): string;
  write(rel: string, text: string): void;
  list(relDir: string): string[];
}

export type ConfigEdit =
  | { op: 'project-routes'; project: string; routes: Record<string, unknown> }
  | { op: 'project-account'; project: string; key: string; account: string | null }
  | { op: 'department-account'; department: string; account: string }
  | { op: 'account-upsert'; id: string; account: unknown }
  | { op: 'account-rename'; id: string; to: string }
  | { op: 'account-remove'; id: string };

export interface EditDescription {
  /** project ids whose report gets the entry; empty = company-wide */
  projects: string[];
  action: string;
  details: string[];
  design: { status: 'matches' | 'deviates' | 'n/a'; note: string };
}
export type EditResult = { ok: true; changed: string[]; describe: EditDescription } | { ok: false; issues: string[] };

const ID = /^[a-z][a-z0-9-]{1,39}$/;

function projectFile(io: ConfigIo, id: string): string | null {
  for (const f of io.list('projects').filter((n) => n.endsWith('.yaml'))) {
    const rel = `projects/${f}`;
    if ((parse(io.read(rel)) as { id?: string } | null)?.id === id) return rel;
  }
  return null;
}

/**
 * Apply one edit to the YAML (comments and layout are kept), validate the WHOLE resulting config (every schema plus the
 * cross-file account rules) and write only if it is valid. Never writes a partial or invalid state.
 */
export function applyConfigEdit(io: ConfigIo, edit: ConfigEdit, homeDir: string, vars?: PathVars, catalogs?: Catalogs): EditResult {
  const texts = new Map<string, string>();
  const get = (rel: string) => texts.get(rel) ?? io.read(rel);
  const docOf = (rel: string): Document => parseDocument(get(rel));
  const put = (rel: string, doc: Document) => { texts.set(rel, doc.toString()); };

  switch (edit.op) {
    case 'project-routes': {
      const rel = projectFile(io, edit.project);
      if (!rel || !edit.routes || typeof edit.routes !== 'object') return { ok: false, issues: ['unknown project or invalid routes'] };
      const doc = docOf(rel);
      for (const [role, value] of Object.entries(edit.routes)) {
        const r = routeSchema.safeParse(value);
        if (!ID.test(role) || !r.success) return { ok: false, issues: ['invalid route for ' + role] };
        doc.setIn(['routes', role], r.data);
      }
      put(rel, doc);
      break;
    }
    case 'project-account': {
      const rel = projectFile(io, edit.project);
      if (!rel) return { ok: false, issues: [`unknown project "${edit.project}"`] };
      if (!edit.key.trim() || /\s/.test(edit.key)) return { ok: false, issues: ['key must be a department id, a provider, or provider:model'] };
      const doc = docOf(rel);
      if (edit.account === null) { doc.deleteIn(['accounts', edit.key]); if ((doc.getIn(['accounts']) as { items?: unknown[] } | undefined)?.items?.length === 0) doc.deleteIn(['accounts']); }
      else doc.setIn(['accounts', edit.key], edit.account);
      put(rel, doc);
      break;
    }
    case 'department-account': {
      const doc = docOf('studio.yaml');
      const depts = doc.get('departments') as { items: { get(k: string): unknown; set(k: string, v: unknown): void }[] };
      const d = depts.items.find((x) => x.get('id') === edit.department);
      if (!d) return { ok: false, issues: [`unknown department "${edit.department}"`] };
      d.set('account', edit.account);
      put('studio.yaml', doc);
      break;
    }
    case 'account-upsert': {
      if (!ID.test(edit.id)) return { ok: false, issues: ['account id: kebab-case, 2-40 chars, start with a letter'] };
      const parsed = accountSchema.safeParse(expandVars(edit.account, vars));
      if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join('.') || 'account'}: ${i.message}`) };
      const doc = docOf('accounts.yaml');
      doc.setIn(['accounts', edit.id], stripDefaults(parsed.data, vars));
      put('accounts.yaml', doc);
      break;
    }
    case 'account-rename': {
      if (!ID.test(edit.to)) return { ok: false, issues: ['new id: kebab-case, 2-40 chars, start with a letter'] };
      const accDoc = docOf('accounts.yaml');
      if (!accDoc.hasIn(['accounts', edit.id])) return { ok: false, issues: [`unknown account "${edit.id}"`] };
      if (accDoc.hasIn(['accounts', edit.to])) return { ok: false, issues: [`account "${edit.to}" already exists`] };
      const pair = (accDoc.get('accounts', true) as YAMLMap<Scalar, unknown>).items.find((x) => String(x.key.value) === edit.id)!;
      pair.key.value = edit.to; // the login directory (home) is untouched, so the login survives the rename
      put('accounts.yaml', accDoc);
      const studioDoc = docOf('studio.yaml');
      for (const d of (studioDoc.get('departments', true) as YAMLSeq<YAMLMap>).items) if (d.get('account') === edit.id) d.set('account', edit.to);
      const rename = (doc: Document, keys: string[]) => {
        if (doc.getIn(keys) !== edit.id) return false;
        doc.setIn(keys, edit.to);
        return true;
      };
      rename(studioDoc, ['cto', 'account']);
      rename(studioDoc, ['cto', 'fallback', 'account']);
      for (const key of Object.keys(studioDoc.toJS().fallbacks ?? {})) rename(studioDoc, ['fallbacks', key, 'account']);
      put('studio.yaml', studioDoc);
      for (const f of io.list('projects').filter((n) => n.endsWith('.yaml'))) {
        const rel = `projects/${f}`; const pd = docOf(rel);
        const m = pd.get('accounts', true) as YAMLMap<Scalar, Scalar> | undefined;
        let touched = false;
        for (const x of m?.items ?? []) if (x.value?.value === edit.id) { x.value.value = edit.to; touched = true; }
        for (const key of Object.keys(pd.toJS().routes ?? {})) {
          if (rename(pd, ['routes', key, 'account'])) touched = true;
          if (rename(pd, ['routes', key, 'fallback', 'account'])) touched = true;
        }
        if (touched) put(rel, pd);
      }
      break;
    }
    default: return { ok: false, issues: ['unknown edit'] };
    case 'account-remove': {
      const doc = docOf('accounts.yaml');
      doc.deleteIn(['accounts', edit.id]);
      put('accounts.yaml', doc);
      break;
    }
  }

  // validate the whole resulting config before anything is written
  const issues: string[] = [];
  try {
    const studio = studioSchema.parse(expandVars(parse(get('studio.yaml')), vars));
    const accounts = accountsSchema.parse(expandVars(parse(get('accounts.yaml')), vars));
    // Like loadConfig: a project file this machine cannot load (e.g. an undeclared ${ROOT:x}) is skipped, unless this edit touches it.
    const projects = io.list('projects').filter((n) => n.endsWith('.yaml')).flatMap((f) => {
      const rel = `projects/${f}`;
      try { return [projectSchema.parse(expandVars(parse(get(rel)), vars))]; } catch (e) { if (texts.has(rel)) throw e; return []; }
    });
    for (const p of projects) if (!(p.profile in studio.profiles)) issues.push(`project ${p.id}: unknown profile "${p.profile}"`);
    const changed = edit.op === 'project-routes' ? { project: edit.project, roles: Object.keys(edit.routes) } : undefined;
    for (const i of validateAccounts(studio, accounts, projects, homeDir, { persisted: true, catalogs, changed })) issues.push(`${i.where}: ${i.message}`);
  } catch (e) { issues.push(e instanceof Error ? e.message.split('\n').slice(0, 6).join(' | ') : String(e)); }
  if (issues.length > 0) return { ok: false, issues };
  const describe = describeEdit(io, edit, texts);
  for (const [rel, text] of texts) io.write(rel, text);
  return { ok: true, changed: [...texts.keys()], describe };
}

/** Do not write defaults (models: []) into the file; keep it as a human would write it. */
function stripDefaults(a: Account, vars?: PathVars): Record<string, unknown> {
  const o: Record<string, unknown> = { provider: a.provider, kind: a.kind, label: a.label };
  if (a.home) o.home = vars ? collapseVars(a.home, vars) : a.home;
  if (a.secretRef) o.secretRef = a.secretRef;
  if (a.models.length) o.models = a.models;
  if (a.limits && Object.keys(a.limits).length) o.limits = a.limits;
  return o;
}

/** ConfigIo over the real disk, rooted at the config directory. */
export function diskIo(root: string, fs: { readFileSync(p: string, e: 'utf8'): string; writeFileSync(p: string, d: string): void; readdirSync(p: string): string[] }): ConfigIo {
  const vars = pathVarsFor(root);
  const files = projectFiles(root,vars,fs.readdirSync);
  return {
    read: (rel) => fs.readFileSync(rel.startsWith('projects/') ? files.get(path.basename(rel))! : path.join(root, rel), 'utf8'),
    write: (rel, text) => {
      const dest = rel.startsWith('projects/') ? localProjectFile(vars, path.basename(rel,'.yaml')) : path.join(root,rel);
      mkdirSync(path.dirname(dest), { recursive:true });
      fs.writeFileSync(dest,text);
    },
    list: (rel) => rel === 'projects' ? [...files.keys()] : fs.readdirSync(path.join(root, rel)),
  };
}

/** What an edit means for the report: which projects, the before/after lines, and how it stands against the design. Called before the write. */
function describeEdit(io: ConfigIo, edit: ConfigEdit, texts: ReadonlyMap<string, string>): EditDescription {
  const lines: string[] = [];
  for (const [rel, text] of texts) lines.push(...diffLines(parse(io.read(rel)), parse(text)).map((l) => `${rel}: ${l}`));
  const allProjects = io.list('projects').filter((n) => n.endsWith('.yaml')).map((f) => (parse(io.read(`projects/${f}`)) as { id: string }).id);
  const studio = parse(io.read('studio.yaml')) as { departments: { id: string; account: string }[] };
  switch (edit.op) {
    case 'project-routes':
      return { projects: [edit.project], action: 'Updated routing for ' + Object.keys(edit.routes).join(', '), details: lines, design: { status: 'n/a', note: 'Client routing' } };
    case 'project-account': {
      const dflt = studio.departments.find((d) => d.id === edit.key)?.account;
      const text = edit.account === null ? `override "${edit.key}" removed: back to the company default` : `"${edit.key}" now uses account ${edit.account}`;
      return { projects: [edit.project], action: `account choice: ${text}`, details: lines, design: edit.account === null ? { status: 'matches', note: 'company default restored' } : { status: edit.account === dflt ? 'matches' : 'deviates', note: dflt ? `company default for ${edit.key} is ${dflt}` : 'project-specific override of the company default' } };
    }
    case 'department-account':
      return { projects: allProjects, action: `company default account of department ${edit.department} is now ${edit.account}`, details: lines, design: { status: 'deviates', note: 'changes the company-wide default every project inherits' } };
    case 'account-upsert':
      return { projects: [], action: `account ${edit.id} added or changed in the registry`, details: lines, design: { status: 'n/a', note: 'account registry' } };
    case 'account-rename':
      return { projects: allProjects, action: `account ${edit.id} renamed to ${edit.to} (departments and projects updated, login kept)`, details: lines, design: { status: 'n/a', note: 'same login, new id' } };
    case 'account-remove':
      return { projects: [], action: `account ${edit.id} removed from the registry`, details: lines, design: { status: 'n/a', note: 'account registry' } };
  }
}
