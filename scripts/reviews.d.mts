import type { Account } from '../packages/core/src/accounts.js';
import type { Target } from '../packages/core/src/config.js';
import type { Evidence } from '../packages/core/src/agency/state.js';
export type Image = { abs: string; rel: string };
export interface Result { text: string; viewed: string[]; tokens: number }
export type Request = (role: string, prompt: string, cwd: string, images?: Image[], avoid?: string) => Promise<Result>;
export function ask(target: Target, account: Account, prompt: string, cwd: string, images?: Image[]): Promise<Result>;
export function review(issue: { title: string; description: string }, evidence: Evidence, brief: string, request: Request, test: string, opts?: { rubric?: string; roots?: string[] }): Promise<string>;
