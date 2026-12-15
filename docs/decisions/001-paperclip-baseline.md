# 001 - Paperclip baseline and Windows findings (P0 spike)

Status: G0 PASSED for the platform on native Windows (runs; claude_local + process adapters; review/approval gate, git worktrees and secret_ref verified, see 002).
Still open: API-key mode, codex/gemini/hermes (need installs/logins from the user), plugin local-path install (P0.8).
Date: 2026-12-14

> Note (2026-12-15 cleanup): the spike scripts (`scripts/spike-*.mjs`), the `projects/sandbox*` folders and `config/projects/sandbox.yaml`
> were removed; they stay in git history (commit `6dae461`). Extensions ended up as our own console (ADR 004), not under `ai-studio/plugins`.
> `scripts/cleanup-spike.mjs` is kept to archive the `SPIKE-sandbox` company in Paperclip.

## Decision
Use Paperclip (MIT) as the control plane. Pin to release **v2026.1207.0**
(git tag in `vendor/paperclip`, commit `89c6e38ad`, npm `paperclipai@2026.1207.0`).
`vendor/` is read-only reference; our extensions live in `ai-studio/plugins`.

## Environment (from scripts/doctor.ps1)
Node 26.13.1, pnpm 12.29.0, git 2.43, Python 3.11, claude 2.1.296.
Missing: codex, gemini, hermes, blender, docker, gitleaks, age, gh.
Windows Developer Mode: OFF.

## Findings on native Windows

| # | Step | Result | Note |
|---|------|--------|------|
| 1 | `pnpm install` in vendor/paperclip | FAIL (exit 1, ~5 min) | `postinstall` -> `scripts/link-plugin-dev-sdk.mjs` creates symlinks: `EPERM symlink`. Needs Developer Mode or admin. |
| 2 | `pnpm install --ignore-scripts` | OK (10 s) | Only dev-plugin SDK linking is skipped. `bin` warnings are because `dist` is not built. |
| 3 | `pnpm dev` (watch mode) | HANG | Dev runner stuck >5 min on `packages/db src/migration-status.ts`; port 3100 never opened. |
| 4 | Same migration-status run standalone | OK (10 s) | Embedded Postgres starts on port 54329; empty DB, ~500 migrations pending. So embedded Postgres works on Windows; the hang is in the watch-mode runner (suspected: two processes starting embedded Postgres on one data dir). |
| 5 | `npx paperclipai@2026.1207.0 onboard --yes` | OK | Official quickstart. First run downloads ~2.8 GB (about 4 min on this network). Server up on 127.0.0.1:3100, `/api/health` = ok, version/commit match the pin. 512 migrations applied in ~10 s. |
| 6 | Agent `claude_local` (subscription login, model claude-haiku-5-5) | OK | issue todo -> in_progress -> done in 36 s, `hello.txt` created. Script: `scripts/spike-adapter.mjs`. |
| 7 | Agent `process` adapter | OK after fix | `command` must be an EXECUTABLE name and `args` a separate string array (`node` + `["make-hello.js"]`). A shell line in `command` fails verification with "execution command was not found" (the docs say "shell command", the code does not). |

## Behaviours worth knowing
- Every new agent goes through a **lifecycle** (`pending_approval` -> `preparing` -> `verifying` -> `ready`). A failing config check leaves it `paused`/`verifying` with `lifecycleError`; fix the config or retry. The seed script must wait for `lifecycleState == ready`.
- **Issue creation is idempotent**: same title/description returns the existing issue (even if assigned to another agent). Seed/test scripts need unique titles.
- Heartbeat timer is off by default on API-created agents; assignment wakes them.
- Local trusted mode: no auth on loopback, binds 127.0.0.1 only. Probing `localhost` worked too once the server was fully up.
- Secrets: `local_encrypted`, master key at `~/.paperclip/instances/default/secrets/master.key` (created by onboard). **Back this file up separately** - losing it loses all stored secrets.
- Built-in DB backups: hourly, keep 30 days, in `~/.paperclip/instances/default/data/backups`.
- Doctor: `paperclipai doctor` passes 12/12 checks on Windows.

## Adapter status (gate G0 needs >= 2)
| Adapter | Status |
|---|---|
| claude_local (subscription) | PASS |
| process | PASS |
| codex_local (ChatGPT login) | PASS with `gpt-5.6-luna`. The `codex` CLI is NOT on PATH, yet agents reach `ready` and run (error text says "ACP agent", so Paperclip appears to use its own ACP engine with the host `~/.codex` login - inferred, not verified). Refused for this account: `gpt-6.1-terra` (also the host config default), `gpt-6.2-sol`, `gpt-5.5`, `gpt-5.4-mini` ("not supported when using Codex with a ChatGPT account"). |
| claude_local (API key) | not run: needs an API key (user action) |
| gemini_local / hermes_local | not run: not installed / no login (user action) |

Caveat: lifecycle `ready` only means the saved config passed Paperclip's check. It does NOT prove the account can use the model; only a real run does
(see `scripts/spike-adapter.mjs <adapter> <model>`). Model lists from `GET /companies/{id}/adapters/codex_local/models` are the generic catalog, not the account's.

## Company seeded (P3.1, 2026-12-14)
`pnpm exec tsx src/cli/seed-company.ts --project sandbox` (in `packages/core`) created company "AI Game Studio" with 22 agents (profile `lean`: 14 claude_local,
8 codex_local), reporting tree under the Producer, budgets split per role, all `ready`. Re-running is idempotent and repairs drift of managed adapterConfig keys
(`cwd, model, timeoutSec, maxTurnsPerRun, env`) while keeping Paperclip-added keys. The older company `SPIKE-sandbox` holds spike agents/issues; archive it when no longer needed.

Cleanup note: after the hung run, the orphaned embedded `postgres.exe` (child of a dead
postmaster) had to be stopped by hand. A pre-existing Postgres on :5432 is unrelated and was not touched.

## How to run (decided)
Runtime = official npm package, not the source checkout:
`npx --registry https://registry.npmjs.org paperclipai@2026.1207.0 run` (after the one-time `onboard`).
`vendor/paperclip` stays as a read-only reference for docs/plugin SDK (installed with `--ignore-scripts`; `pnpm dev` watch mode is NOT used on Windows).

## Open questions
- Developer Mode ON would let the source checkout install cleanly; only needed if we later build plugins from source.
- Plugin SDK / execution-policy / approval hooks: see 002 (next task).

## Fallback
If a blocking limitation appears in 002, follow Appendix A of the plan (custom lean orchestrator).
