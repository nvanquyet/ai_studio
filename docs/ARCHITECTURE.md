# Architecture and extension guide

```
 you (CTO) ──> Studio Console (packages/core/src/console) ──> Paperclip API (:3100) ──> agents (claude/codex/gemini/hermes CLIs)
                    │  reads snapshot, decides cards, edits config, stores keys
                    ▼
   config/*.yaml  ◄──  pure modules (packages/core/src/*)  ──►  project repos anywhere under a declared root
                                                                (../projects or data/roots.yaml) + worktrees in ../projects/_worktrees
```
Paperclip owns: company, agents, issues, approvals, routines, secrets, runs. We own: policy and config (what the company *is*), the merge gate, intake, skills, security tooling, forecast, console. Rule of the codebase: **decisions are pure functions with tests; CLIs and the server only do I/O around them.**

## Module map (`packages/core/src`)
| Area | Files | What it decides |
|---|---|---|
| Config | `config.ts`, `loader.ts`, `accounts.ts`, `routines/routines.ts` | Schemas (zod) for studio, accounts, projects, routines; cross-file validation. |
| Accounts | `accounts.ts`, `accountsStatus.ts` | Which account an agent uses (dept > provider:model > provider > default), env for the CLI, login state. |
| Paths | `paths.ts`, `pathGuard.ts` | `${PROJECTS}` / `${DATA}` / `${ROOT:<name>}` variables (roots per machine in `data/roots.yaml`); where agents may work (`projectGuard`, `checkProject`), worktree folder (`worktreeDirOf`). See PROJECTS.md. |
| Seed | `seed/plan.ts`, `seed/apply.ts`, `seed/projectSetup.ts` | Per-project agents, adapter config, drift repair; Paperclip project + worktree policy (never initialises an attached repo). |
| Intake | `intake/policy.ts`, `intake/concurrency.ts` | Issue levels, reviewer choice (other provider), execution policy, per-provider caps. |
| Gate | `classifier.ts`, `gate/mergeGate.ts`, `gate/git.ts`, `gate/cto.ts`, `gate/ctoFlow.ts`, `gate/issueState.ts` | L0/L1/L2, merge verdict, digest-bound CTO card. |
| Security | `security/secrets.ts`, `vault.ts`, `hashChain.ts`, `skills/scan.ts`, `ops/bundle.ts` | Secret scan, AES-GCM vault, audit chain, skill vetting, encrypted backup. |
| Ops data | `ops/studioData.ts`, `ops/jobs.ts`, `ops/changeReport.ts` | Every runtime folder under `${DATA}` (reports, audit, backups, secrets) and the one-time move from the old sibling folders. |
| Forecast | `forecast/*` | Velocity, ETA, Gantt HTML. |
| Routines | `routines/routines.ts` | Which agent runs which scheduled routine, idempotent apply. |
| Console | `console/*` | Snapshot/graph model, accounts view, config editor, new/attach project (`newProject.ts`), server, web UI. |

CLIs (`src/cli/*.ts`, wired as `pnpm <name>` in the root `package.json`) parse flags, call the modules, print. They contain no policy.

## How to extend
- **New department/role**: `config/studio.yaml` (+ prompt in `agents/<dept>/<role>.md`, skills in `config/skills.yaml`), then `pnpm check`, `pnpm seed`, `pnpm publish-prompts`, `pnpm publish-skills`.
- **New provider/adapter**: `ADAPTER_TYPES` in `config.ts`, `HOME_ENV` / `API_KEY_ENV` in `accounts.ts`, `ADAPTER_OF_PROVIDER` / `LOGIN` in `accountsStatus.ts`; verify the login-directory variable with a real login before trusting it.
- **New approval rule (what is L2)**: `config/approval-rules.yaml`; test in `classifier.test.ts`.
- **New kind of CTO card**: build the payload like `buildCtoRequest` (`kind` field), create with `POST /companies/:id/approvals` (type `request_board_approval`); the console already shows any pending approval, add kind-specific fields in `toCard` (`console/model.ts`).
- **New routine**: `config/routines.yaml` (see ROUTINES.md).
- **New console view/endpoint**: see CONSOLE.md "Cấu trúc code".
- **New gate check** (e.g. license audit): add an input to `GateInput` in `mergeGate.ts` + a blocker rule + test, compute it in `cli/merge.ts`.

## Paperclip facts we rely on (verified live against v2026.1207.0)
Idempotent issue creation on title+description; labels are `labelIds`; `executionPolicy` stages (review by agent, approval by user `local-board`); approvals API (`request_board_approval`, approve/reject/cancel); routines + schedule triggers; secrets (create, rotate); `live-runs`; worktree via `executionWorkspacePolicy`. Known limits: the Codex sandbox on Windows cannot reach `127.0.0.1:3100` (workers cannot call back: the board finalises); `vendor/paperclip` source may be newer than the npm runtime, so verify a route live before depending on it.

## Testing
`pnpm check` runs everything (vitest, typecheck, config and prompt validation). Console UI evidence screenshots: `docs/evidence/console-*.png` (see CONSOLE.md `?static=1`). The live-only paths (real approvals, secrets, agent runs) are exercised by hand: see the "Verification status" table in [docs/decisions/004-console-cto-cards-routines.md](decisions/004-console-cto-cards-routines.md).
