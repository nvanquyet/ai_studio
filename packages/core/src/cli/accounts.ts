import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME_ENV, resolveAccount, type Account } from '../accounts.js';
import { ADAPTER_OF_PROVIDER, LOGIN, accountWhere, loginState } from '../accountsStatus.js';
import { loadConfig } from '../loader.js';

// Usage:
//   tsx src/cli/accounts.ts list                 every account, where its login lives, whether it is logged in, who uses it
//   tsx src/cli/accounts.ts matrix [--project p] which account each department uses in each project (and why)
//   tsx src/cli/accounts.ts login <account-id>   create the account's own login directory and run the CLI's login against it
// Never prints tokens or file contents. Login state is read from the CLI itself (claude) or from the presence of its credential file.
const [cmd = 'list', arg] = process.argv.slice(2);
const flagVal = (n: string) => { const a = process.argv.slice(2); const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const here = path.dirname(fileURLToPath(import.meta.url));
const aiStudio = path.resolve(here, '../../../..');
const { studio, accounts, projects } = loadConfig(path.join(aiStudio, 'config'), (d) => readdirSync(d));

const loginStateText = (a: Account) => loginState(a).text;

if (cmd === 'list') {
  const usedBy = new Map<string, Set<string>>();
  for (const p of projects) for (const d of studio.departments.filter((x) => (studio.profiles[p.profile] ?? []).includes(x.id))) {
    const r = resolveAccount(studio, accounts, p, d);
    if (r) usedBy.set(r.id, new Set([...(usedBy.get(r.id) ?? []), p.id]));
  }
  for (const [id, a] of Object.entries(accounts.accounts)) {
    console.log(`${id}  [${a.provider} / ${a.kind}]`);
    console.log(`    ${a.label}`);
    console.log(`    where : ${accountWhere(a)}`);
    console.log(`    state : ${loginStateText(a)}`);
    console.log(`    used  : ${[...(usedBy.get(id) ?? [])].join(', ') || '(no project)'}`);
  }
} else if (cmd === 'matrix') {
  for (const p of projects.filter((x) => !flagVal('project') || x.id === flagVal('project'))) {
    console.log(`project ${p.id}`);
    for (const d of studio.departments.filter((x) => (studio.profiles[p.profile] ?? []).includes(x.id))) {
      const r = resolveAccount(studio, accounts, p, d);
      console.log(`  ${d.id.padEnd(14)} ${d.adapter.padEnd(13)} ${(d.model ?? '-').padEnd(18)} -> ${r?.id ?? '???'}  (${r?.source === 'default' ? 'department default' : `project override: ${r?.override}`})`);
    }
  }
} else if (cmd === 'login') {
  const a = arg ? accounts.accounts[arg] : undefined;
  if (!a) { console.error(`unknown account "${arg}". Known: ${Object.keys(accounts.accounts).join(', ')}`); process.exit(2); }
  const adapter = ADAPTER_OF_PROVIDER[a.provider];
  if (a.kind !== 'subscription' || !a.home || !adapter) { console.error(a.kind === 'api_key' ? `account ${arg} uses an API key: create the secret "${a.secretRef}" in the Paperclip UI (Secrets)` : `account ${arg} needs no login`); process.exit(a.kind === 'api_key' ? 0 : 2); }
  const l = LOGIN[adapter]!; const h = HOME_ENV[adapter]!;
  mkdirSync(a.home, { recursive: true });
  console.log(`Logging in "${arg}" (${a.label}) into its own directory: ${a.home}\n${l.note ? l.note + '\n' : ''}`);
  const r = spawnSync(process.platform === 'win32' ? 'cmd' : l.cmd, process.platform === 'win32' ? ['/c', l.cmd, ...l.args] : l.args, { stdio: 'inherit', env: { ...process.env, [h.env]: a.home } });
  console.log(`\nstate: ${loginStateText(a)}`);
  process.exit(r.status ?? 1);
} else { console.error('commands: list | matrix [--project id] | login <account-id>'); process.exit(2); }
