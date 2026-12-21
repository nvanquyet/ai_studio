export interface Bundle { text: string; included: string[]; truncated: string[]; notInspected: { path: string; reason: string }[]; images: { rel: string; abs: string }[]; bytes: number }
export type Verdict = 'pass' | 'concerns' | 'fail' | 'unknown';
export const LIMITS: { totalBytes: number; fileBytes: number };
export const RUBRIC: string;
export function parseReviewFiles(description: string): string[];
export function checkReadable(root: string, rel: string, imageRoots?: string[]): { ok: true; abs: string; rel: string; image: boolean } | { ok: false; reason: string };
export function buildBundle(root: string, paths: string[], read: (abs: string) => string | null, limits?: { totalBytes: number; fileBytes: number }, exists?: (abs: string) => boolean, imageRoots?: string[]): Bundle;
export function buildPrompt(i: { title: string; description: string; bundle: Bundle; rubric?: string }): string;
export function agyInput(prompt: string): string;
export function parseAgyStream(stdout: string): { text: string; error: string | null; usage: unknown; viewed: string[] };
export function enforceViewed(verdict: Verdict, images: { rel: string; abs: string }[], viewed: string[]): { verdict: Verdict; notOpened: string[] };
export function parseVerdict(text: string): Verdict;
export function runAgy(prompt: string, o?: { model?: string; cwd?: string; timeoutMs?: number; command?: string; spawnFn?: unknown }): Promise<{ ok: boolean; error: string | null; stdout: string; stderr: string }>;
export function formatComment(i: { verdict: Verdict; text: string; bundle: Bundle; model?: string; usage?: unknown; notOpened?: string[] }): string;
export function pickAssigned(issues: unknown, agentId: string): { id: string; identifier?: string; title: string; description?: string } | null;
