import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { effortSchema, targetSchema, type StudioConfig } from '../config.js';
import { modelChoices, type Account, type AccountsConfig, type Catalogs, type ModelOption, type ModelCatalog } from '../accounts.js';
import { atomic, hash, read } from '../agency/state.js';
import type { LoginState } from '../accountsStatus.js';

const option = z.object({
  id: targetSchema.shape.model, label: z.string().min(1).max(120), efforts: z.array(effortSchema),
  aliases: z.array(targetSchema.shape.model).optional(),
});
const cacheEntry = z.object({ checkedAt: z.string().datetime(), models: z.array(option).min(1).max(500) });
const efforts = (values: string[]) => [...new Set(values.filter((v) => effortSchema.safeParse(v).success))];
const normalize = (values: ModelOption[]) => [...new Map(values.filter((m) => option.safeParse(m).success).map((m) => [m.id,m])).values()];

const codexPage = z.object({
  data: z.array(z.object({ model: z.string(), displayName: z.string().optional(), hidden: z.boolean().optional(),
    supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).default([]) })),
  nextCursor: z.string().nullish(),
});
export function codexModels(data: unknown) {
  const page = codexPage.parse(data);
  return { next: page.nextCursor, models: normalize(page.data.filter((m) => !m.hidden).map((m) => ({
    id: m.model, label: m.displayName || m.model, efforts: efforts(m.supportedReasoningEfforts.map((v) => v.reasoningEffort)),
  }))) };
}
export function claudeModels(data: unknown) {
  const models = z.array(z.object({ value: z.string(), displayName: z.string(), supportsEffort: z.boolean().optional(),
    supportedEffortLevels: z.array(z.string()).optional() })).parse(data);
  return normalize(models.filter((m) => m.value !== 'default').map((m) => {
    const version = /^(Opus|Sonnet|Haiku|Fable) (\d+)\.(\d+)$/i.exec(m.displayName);
    const aliases = version && version[1]!.toLowerCase() === m.value ? ['claude-' + m.value + '-' + version[2] + '-' + version[3]] : [];
    return { id: m.value, label: m.displayName, aliases, efforts: m.supportsEffort === false ? [] : efforts(m.supportedEffortLevels ?? []) };
  }));
}
export function agyModels(text: string, levels: string[]) {
  return normalize(text.split(/\r?\n/).flatMap((line) => {
    const [id, label] = line.trim().split('\t');
    return id && label ? [{ id, label, efforts: efforts(levels) }] : [];
  }));
}

function envFor(account: Account) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|BASE_URL)$/i.test(k)) delete env[k];
  if (account.provider === 'openai') env.CODEX_HOME = account.home;
  if (account.provider === 'claude') env.CLAUDE_CONFIG_DIR = account.home;
  return env;
}

// Only initialization and metadata RPCs. No thread, user message, generation, or agent task.
function listByRpc(a: Account, cwd: string): Promise<ModelOption[]> {
  const codex = a.provider === 'openai';
  return new Promise((resolve, reject) => {
    const proc = spawn(codex ? 'codex' : 'claude', codex ? ['app-server'] :
      ['--print','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence',
        '--tools','','--strict-mcp-config','--disable-slash-commands'], { cwd, env: envFor(a), windowsHide: true });
    const lines = createInterface({ input: proc.stdout });
    const timer = setTimeout(() => stop(), 20000);
    let settled = false, builtin = false, current = 1;
    const models: ModelOption[] = [];
    function stop(result?: ModelOption[]) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      proc.stdin.end();
      const cleanup = setTimeout(() => proc.kill(), 1200);
      cleanup.unref();
      if (result?.length && !builtin) resolve(result);
      else reject(Error('Model catalog unavailable'));
    }
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + '\n');
    proc.on('error', () => stop());
    proc.on('close', () => stop());
    proc.stdin.on('error', () => stop());
    proc.stderr.on('data', (b) => {
      if (codex && /falling back to (?:built.?in|bundled)|failed to (?:refresh|fetch) (?:remote )?models/i.test(String(b))) builtin = true;
    });
    lines.on('line', (line) => {
      if (settled) return;
      try {
        const msg = JSON.parse(line);
        if (!codex) {
          if (msg.type === 'control_response' && msg.response?.request_id === '1') stop(claudeModels(msg.response.response.models));
          return;
        }
        if (msg.id !== current) return;
        if (msg.error) return stop();
        if (current === 1) {
          send({ method: 'initialized', params: {} });
          send({ id: ++current, method: 'account/read', params: { refreshToken: false } });
        } else if (current === 2) {
          if (!msg.result?.account) return stop();
          send({ id: ++current, method: 'model/list', params: { includeHidden: false, limit: 100 } });
        } else {
          const page = codexModels(msg.result);
          models.push(...page.models);
          if (page.next && current < 12) send({ id: ++current, method: 'model/list', params: { includeHidden: false, limit: 100, cursor: page.next } });
          else stop(normalize(models));
        }
      } catch { stop(); }
    });
    send(codex ? { id: 1, method: 'initialize', params: { clientInfo: { name: 'ai_studio', title: 'AI Studio', version: '1.0.0' } } }
      : { type: 'control_request', request_id: '1', request: { subtype: 'initialize' } });
  });
}
export async function discover(a: Account, cwd: string, studio: StudioConfig) {
  if (a.kind === 'none' && a.provider === 'antigravity') {
    const r = await promisify(execFile)('agy', ['models'], { cwd, env: envFor(a), windowsHide: true, timeout: 18000 });
    return agyModels(r.stdout, studio.efforts?.antigravity ?? []);
  }
  if (a.kind !== 'subscription' || !a.home || !existsSync(a.home) || !['openai','claude'].includes(a.provider)) return [];
  const result = await listByRpc(a,cwd);
  if (a.provider === 'openai') {
    // App Server can return its generic bundled list offline. Never broaden the login's picker with it.
    const file = path.join(a.home, 'models_cache.json');
    if (existsSync(file)) {
      const cache = read<{ models: { visibility: string; slug: string }[]; fetched_at?: string }>(file, { models: [] });
      const visible = new Set(cache.models.filter((m) => m.visibility === 'list').map((m) => m.slug));
      if (cache.fetched_at && Date.now() - Date.parse(cache.fetched_at) > 24 * 3600000) throw Error('Stale provider cache');
      if (visible.size) return result.filter((m) => visible.has(m.id));
    }
  }
  return result;
}

export type CatalogReader = (studio: StudioConfig, accounts: AccountsConfig, states: Record<string, LoginState>, force?: boolean) => Promise<Catalogs>;
export function modelCatalogReader(dataDir: string, probe = discover): CatalogReader {
  const folder = path.join(dataDir, 'model-catalog');
  const pending = new Map<string, Promise<ModelCatalog>>();
  const memory = new Map<string, { expires: number; value: ModelCatalog }>();
  return async (studio, accounts, states, force = false) => {
    mkdirSync(folder, { recursive: true });
    const entries = await Promise.all(Object.entries(accounts.accounts).map(async ([id, a]): Promise<[string,ModelCatalog]> => {
      if (states[id]?.kind === 'not_logged_in') return [id,{ source: 'signed-out', models: [] }];
      if (a.kind === 'api_key') {
        // Paperclip holds the key. Never borrow an unrelated local CLI's entitlements.
        const models = modelChoices(studio,a).map((id) => ({id,label:id,efforts:studio.efforts?.[a.provider] ?? []}));
        return [id,{ source: 'configured', models }];
      }
      const authFile = a.home && path.join(a.home,a.provider === 'openai' ? 'auth.json' : '.credentials.json');
      const key = hash([id,a.provider,a.home,a.models,authFile && existsSync(authFile) ? statSync(authFile).mtimeMs : null]);
      const file = path.join(folder,key + '.json');
      const prev = memory.get(key);
      if (!force && prev && prev.expires > Date.now()) return [id,prev.value];
      const load = async (): Promise<ModelCatalog> => {
        try {
          const models = normalize(await probe(a,folder,studio)).filter((m) => !a.models.length || [m.id,...m.aliases ?? []].some((x) => a.models.includes(x)));
          const entry = cacheEntry.parse({ checkedAt: new Date().toISOString(), models });
          atomic(file, entry);
          return { ...entry, source: 'cli' };
        } catch {
          try {
            const saved = cacheEntry.parse(read(file, null));
            if (Date.now() - Date.parse(saved.checkedAt) < 24*3600000) return { ...saved, source: 'cache' };
          } catch { /* Never infer an account's list from another login. */ }
          return { source: 'unavailable', models: [] };
        }
      };
      if (!pending.has(key)) pending.set(key, load().finally(() => pending.delete(key)));
      const value = await pending.get(key)!;
      memory.set(key,{ expires: Date.now() + (value.source === 'cli' ? 300000 : 60000), value });
      return [id,value];
    }));
    return Object.fromEntries(entries);
  };
}
