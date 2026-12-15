import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/loader.js';
import { createIntakeIssue } from '../src/intake/create.js';
import type { PaperclipApi } from '../src/paperclip/client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { studio, rules, projects } = loadConfig(path.resolve(here, '../../../config'), (d) => readdirSync(d));
const demo = projects.find((p) => p.id === 'demo')!;
const AUTH = 'Execution configuration check failed. Authentication failed.';

const apiWith = (agents: unknown[]): PaperclipApi => ({
  async request<T>(method: string, route: string) {
    if (route === '/companies') return [{ id: 'c1', name: studio.company.name }] as T;
    if (route.endsWith('/agents')) return agents as T;
    if (route.endsWith('/projects')) return [{ id: 'p1', name: demo.name }] as T;
    throw new Error(`unexpected ${method} ${route}`);
  },
});

describe('intake: why a task cannot be placed', () => {
  it('no agents at all: asks to seed the project', async () => {
    await expect(createIntakeIssue(apiWith([]), studio, rules, demo, { department: 'design', title: 'x' }, { dryRun: true })).rejects.toThrow(/seed the project first/);
  });
  it('agents paused by a failed login check: says so, with the account to sign in', async () => {
    const paused = { id: 'a1', name: 'Game Designer [demo]', status: 'paused', lifecycleError: AUTH, metadata: { studio: { department: 'design', role: 'game-designer', project: 'demo', account: { id: 'claude-main' } } } };
    await expect(createIntakeIssue(apiWith([paused]), studio, rules, demo, { department: 'design', title: 'x' }, { dryRun: true }))
      .rejects.toThrow(/is paused \(1\): Execution configuration check failed\. Authentication failed\..*pnpm accounts login claude-main/);
  });
});
