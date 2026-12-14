import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { HOME_ENV, isDefaultSession, type Account } from './accounts.js';
import type { AdapterType } from './config.js';

/** The adapter whose CLI an account's provider logs in with. */
export const ADAPTER_OF_PROVIDER: Record<string, AdapterType> = { claude: 'claude_local', openai: 'codex_local', google: 'gemini_local', nous: 'hermes_local' };

/** The command that logs an account in (run by `pnpm accounts login <id>`, which points the CLI at the account's own directory). */
export const LOGIN: Record<string, { cmd: string; args: string[]; note?: string }> = {
  claude_local: { cmd: 'claude', args: ['auth', 'login'] },
  codex_local: { cmd: 'codex', args: ['login'] },
  gemini_local: { cmd: 'gemini', args: [], note: 'choose "Login with Google" in the Gemini CLI, then quit' },
  hermes_local: { cmd: 'hermes', args: ['setup'], note: 'configure the provider inside Hermes, then quit' },
};
const CREDENTIAL_FILE: Record<string, string> = { codex_local: 'auth.json', gemini_local: 'oauth_creds.json' };

export type LoginKind = 'logged_in' | 'not_logged_in' | 'api_key' | 'no_login' | 'unknown';
export interface LoginState { kind: LoginKind; text: string }

interface ClaudeStatus { loggedIn?: boolean; authMethod?: string; email?: string; subscriptionType?: string }
const identityOf = (j: ClaudeStatus) => [j.email, j.subscriptionType ? `(${j.subscriptionType})` : ''].filter(Boolean).join(' ');
/** `claude auth status` for one login directory. The CLI exits non-zero when logged out but still prints its JSON status. Never reads tokens. */
function claudeStatus(env: NodeJS.ProcessEnv): ClaudeStatus | null {
  const r = spawnSync(process.platform === 'win32' ? 'cmd' : 'claude', process.platform === 'win32' ? ['/c', 'claude', 'auth', 'status'] : ['auth', 'status'], { env, encoding: 'utf8', timeout: 30_000 });
  try { return JSON.parse(r.stdout) as ClaudeStatus; } catch { return null; }
}
const claudeIdentity = (env: NodeJS.ProcessEnv): string => { const j = claudeStatus(env); return j?.loggedIn ? identityOf(j) : ''; };

/** Where an account's login lives, for display. */
export function accountWhere(a: Account): string {
  return a.kind === 'subscription' ? a.home! : a.kind === 'api_key' ? `secret ${a.secretRef}` : '-';
}

/**
 * Whether an account is logged in. Reads state from the CLI (claude) or from the presence of its credential file; never
 * reads or returns tokens. `secretNames` = names of the Paperclip secrets that exist (an api_key account is "ready" once its secret exists).
 */
export function loginState(a: Account, secretNames?: ReadonlySet<string>): LoginState {
  const adapter = ADAPTER_OF_PROVIDER[a.provider];
  if (a.kind === 'none') return { kind: 'no_login', text: 'no login needed' };
  if (a.kind === 'api_key') {
    if (!secretNames) return { kind: 'unknown', text: `key in Paperclip secret ${a.secretRef} (existence not checked)` };
    return secretNames.has(a.secretRef!) ? { kind: 'api_key', text: `key stored in secret ${a.secretRef}` } : { kind: 'not_logged_in', text: `NO KEY YET: secret ${a.secretRef} does not exist` };
  }
  if (!adapter) return { kind: 'unknown', text: 'unknown provider' };
  const env = { ...process.env, ...(a.home && HOME_ENV[adapter] && !isDefaultSession(a) ? { [HOME_ENV[adapter]!.env]: a.home } : {}) };
  if (adapter === 'claude_local') {
    if (a.home && !existsSync(a.home)) return { kind: 'not_logged_in', text: 'NOT LOGGED IN (directory does not exist yet)' };
    const j = claudeStatus(env);
    if (!j) return { kind: 'unknown', text: 'could not check (claude CLI missing?)' };
    return j.loggedIn ? { kind: 'logged_in', text: `logged in as ${identityOf(j) || j.authMethod}` } : { kind: 'not_logged_in', text: 'NOT LOGGED IN' };
  }
  const cred = CREDENTIAL_FILE[adapter];
  if (!a.home || !existsSync(a.home)) return { kind: 'not_logged_in', text: 'NOT LOGGED IN (directory does not exist yet)' };
  if (cred) return existsSync(path.join(a.home, cred)) ? { kind: 'logged_in', text: 'logged in (credential file present)' } : { kind: 'not_logged_in', text: 'NOT LOGGED IN' };
  return readdirSync(a.home).length > 0 ? { kind: 'unknown', text: 'directory has content (login not verifiable)' } : { kind: 'not_logged_in', text: 'NOT LOGGED IN' };
}
