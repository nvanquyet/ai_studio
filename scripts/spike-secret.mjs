#!/usr/bin/env node
// P0.9: create a Paperclip secret, bind it by secret_ref in an agent env, prove the child process receives it (length only).
import path from 'node:path';
import { existsSync, readFileSync, rmSync } from 'node:fs';
const BASE = 'http://127.0.0.1:3100/api';
const api = async (m, r, b) => { const res = await fetch(BASE + r, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const t = await res.text(); if (!res.ok) throw new Error(`${m} ${r} -> ${res.status} ${t.slice(0, 400)}`); return t ? JSON.parse(t) : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cs = await api('GET', '/companies');
const company = (Array.isArray(cs) ? cs : cs.companies).find((c) => c.name === 'SPIKE-sandbox');
const name = 'SPIKE_SECRET_' + Date.now().toString(36).toUpperCase();
const secret = await api('POST', `/companies/${company.id}/secrets`, { name, value: 'not-a-real-secret-0123456789' });
console.log('secret created', secret.id, 'name', name);
const cwd = path.resolve(import.meta.dirname, '../../projects/sandbox/secret');
const out = cwd + '\\secret-check.txt'; if (existsSync(out)) rmSync(out);
const agent = await api('POST', `/companies/${company.id}/agents`, {
  name: 'SecretProbe-' + Date.now().toString(36), role: 'engineer', title: 'Probe', capabilities: 'probe',
  adapterType: 'process',
  adapterConfig: { cwd, command: 'node', args: ['check-secret.js'], timeoutSec: 60, env: { SPIKE_SECRET: { type: 'secret_ref', secretId: secret.id, version: 'latest' } } },
});
const issue = await api('POST', `/companies/${company.id}/issues`, { title: 'Secret probe ' + Date.now().toString(36), description: 'run the probe', status: 'todo', priority: 'low', assigneeAgentId: agent.id });
for (let i = 0; i < 20 && !existsSync(out); i++) await sleep(4000);
const got = existsSync(out) ? readFileSync(out, 'utf8') : '(no output file)';
const list = await api('GET', `/companies/${company.id}/secrets`).catch(() => null);
const listed = JSON.stringify(list ?? '').includes('not-a-real-secret');
console.log('RESULT ' + JSON.stringify({ childSees: got, secretValueLeakedInListApi: listed }));
