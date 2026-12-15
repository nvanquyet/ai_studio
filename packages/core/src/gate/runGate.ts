import { execSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ApprovalRules } from '../classifier.js';
import type { ProjectConfig } from '../config.js';
import type { PaperclipApi } from '../paperclip/client.js';
import { labelNames } from '../paperclip/labels.js';
import { scanDiff, scanSecrets, type SecretFinding } from '../security/secrets.js';
import { changeDigest } from './cto.js';
import { advanceCtoCard, type CtoStepResult } from './ctoFlow.js';
import { changedPaths, commitAll, diffText, mergeBranch, untrackedPaths, type MergeResult } from './git.js';
import { issueGateState, type IssueGateState, type IssueGateView } from './issueState.js';
import { decideMerge, type GateDecision, type QaStatus } from './mergeGate.js';
import { matchesAny } from '../glob.js';
import { recordChange } from '../ops/changeReport.js';

export interface GateIssue extends IssueGateView {
  id: string; companyId: string; identifier?: string; title: string; labels?: { name: string }[];
  currentExecutionWorkspace?: { cwd: string; branchName: string; baseRef?: string | null } | null;
}

export interface GateReport {
  issue: { id: string; identifier: string; title: string; status: string };
  workspace: { cwd: string; branch: string; base: string } | null;
  paths: string[];
  qa: QaStatus | 'not_run';
  qaTail: string;
  state: IssueGateState | null;
  decision: GateDecision | null;
  /** what happened with the CTO card, null when the change is not L2 */
  card: CtoStepResult | null;
  cardNote: string;
  secrets: { rule: string; file: string; line: number; redacted: string }[];
  merged: MergeResult | null;
  /** why nothing could be evaluated (no worktree, not finished...) */
  stopped: string | null;
}

export interface GateOptions {
  apply?: boolean;
  /** CTO's own explicit authorisation from the command line (not through a card) */
  ctoApproved?: boolean;
  security?: 'none' | 'low' | 'medium' | 'high' | 'critical';
  /** where to write the project's change report, and who is acting. Omit to write no report. */
  report?: { personal: string; actor: string };
}

/**
 * The whole merge gate for one issue, shared by `pnpm merge` and the console: QA (the project's own test command), secret scan of what the
 * task adds, review and CTO-card state, verdict, and -- with apply -- create the card when needed or commit and merge when allowed.
 * Without apply nothing is written anywhere.
 */
export async function runGate(api: PaperclipApi, rules: ApprovalRules, project: ProjectConfig, issueRef: string, opts: GateOptions = {}): Promise<GateReport> {
  const issue = await api.request<GateIssue>('GET', `/issues/${issueRef}`);
  const ident = issue.identifier ?? issue.id;
  const base: GateReport = { issue: { id: issue.id, identifier: ident, title: issue.title, status: issue.status }, workspace: null, paths: [], qa: 'not_run', qaTail: '', state: null, decision: null, card: null, cardNote: '', secrets: [], merged: null, stopped: null };
  if (project.access === 'read-only') return { ...base, stopped: `project "${project.id}" is read-only: nothing is ever merged into it` };
  const ws = issue.currentExecutionWorkspace;
  if (!ws) return { ...base, stopped: 'issue has no execution workspace (no worktree to merge)' };
  const baseRef = ws.baseRef ?? project.baseBranch;
  const state = issueGateState(issue);
  if (!state.finished) return { ...base, workspace: { cwd: ws.cwd, branch: ws.branchName, base: baseRef }, state, stopped: `not finished: issue status "${issue.status}"` };

  let qa: QaStatus = 'pass'; let qaOutput = '';
  try { qaOutput = execSync(project.test.command, { cwd: ws.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60 * 1000 }); }
  catch (e) { qa = 'fail'; qaOutput = String((e as { stdout?: string }).stdout ?? '') + String((e as { stderr?: string }).stderr ?? ''); }

  const paths = changedPaths(ws.cwd, baseRef);
  const found: SecretFinding[] = scanDiff(diffText(ws.cwd, baseRef));
  const untracked = untrackedPaths(ws.cwd);
  for (const rel of untracked) {
    const abs = path.join(ws.cwd, rel);
    try { if (statSync(abs).size <= 1_000_000) found.push(...scanSecrets(rel, readFileSync(abs, 'utf8'))); } catch { /* unreadable file: skip */ }
  }
  const input = (ctoApproved: boolean) => ({ rules, changedPaths: paths, labels: labelNames(issue), securitySeverity: opts.security ?? 'none', secretFindings: found.length, qa, crossReview: state.crossReview, ctoApproved });
  let decision = decideMerge(input(state.ctoApproved || !!opts.ctoApproved));
  let card: CtoStepResult | null = null; let cardNote = '';
  if (decision.action === 'wait_cto') {
    const files = untracked.flatMap((rel) => { try { return [{ path: rel, content: readFileSync(path.join(ws.cwd, rel), 'utf8') }]; } catch { return []; } });
    const digest = changeDigest(paths, diffText(ws.cwd, baseRef), files);
    card = await advanceCtoCard(api, { companyId: issue.companyId, issueId: issue.id, issueIdentifier: ident, title: issue.title, reasons: decision.reasons, changedPaths: paths, digest, qa, crossReview: state.crossReview }, { dryRun: !opts.apply });
    if (card.step === 'approved') { decision = decideMerge(input(true)); cardNote = `CTO card ${card.approvalId}: approved`; }
    else if (card.step === 'waiting') cardNote = `CTO card ${card.approvalId}: waiting for the CTO (studio console or Paperclip)`;
    else if (card.step === 'rejected') { decision = { ...decision, action: 'blocked', blockers: [`CTO ${card.reason === 'rejected' ? 'rejected' : 'asked for changes on'} card ${card.approvalId}; change the work and run again`] }; cardNote = `CTO card ${card.approvalId}: ${card.reason}`; }
    else cardNote = card.approvalId === '(dry-run)' ? 'no CTO card yet (check only: apply to create it)' : `CTO card ${card.approvalId} created${card.cancelledStale.length ? `; cancelled ${card.cancelledStale.length} stale card(s)` : ''}`;
  }
  const report: GateReport = { ...base, workspace: { cwd: ws.cwd, branch: ws.branchName, base: baseRef }, paths, qa, qaTail: qa === 'fail' ? qaOutput.split('\n').slice(-10).join('\n') : '', state, decision, card, cardNote,
    secrets: found.slice(0, 20).map((f) => ({ rule: f.rule, file: f.file, line: f.line, redacted: f.redacted })) };
  if (decision.action === 'merge' && opts.apply) {
    const msg = `${issue.title} (${ident})`;
    commitAll(ws.cwd, `feat: ${msg}`);
    report.merged = mergeBranch(project.repo, baseRef, ws.branchName, `merge: ${msg}`);
  }
  if (opts.report && opts.apply) {
    const designFiles = paths.filter((p) => matchesAny(p, rules.l2.paths));
    if (report.merged) recordChange(opts.report.personal, project.id, { at: new Date(), area: 'merge', actor: opts.report.actor, action: `${ident} merged into ${baseRef} (${report.merged.sha.slice(0, 10)})`, details: [`task: ${issue.title}`, `files: ${paths.join(', ') || '(none)'}`, `qa: ${qa}; cross-review: ${state.crossReview}; level ${decision.level}`, ...(card?.step === 'approved' ? [`CTO card ${card.approvalId} approved`] : [])],
      design: designFiles.length ? { status: 'deviates', note: `changes design files (${designFiles.join(', ')}) with the CTO's approval` } : { status: 'matches', note: 'no design file touched' } });
    else if (card?.step === 'requested') recordChange(opts.report.personal, project.id, { at: new Date(), area: 'gate', actor: opts.report.actor, action: `${ident}: CTO approval card created`, details: [`why: ${decision.reasons.join('; ')}`, `files: ${paths.join(', ')}`], design: { status: 'deviates', note: 'a design change waits for the CTO' } });
  }
  return report;
}
