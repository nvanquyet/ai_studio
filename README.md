# AI Studio

A self-hosted "AI game company": departments of AI agents (Manager, Design, Engineering, QA,
2D/3D/Animation, Security, DevOps, ...) coordinated by [Paperclip](https://github.com/paperclipai/paperclip),
with CTO approval gates for big decisions, cross-department review, scheduled management routines,
and a live console (graph in 2D / 2.5D / 3D) where you approve cards and manage accounts.

## Start here (operator guide)
| I want to... | Read / run |
|---|---|
| **Start everything (Windows, only Node 24+ needed)** | double-click `start-studio.cmd`, then open http://127.0.0.1:3200/studio/ and create the owner account |
| See the company live, approve CTO cards, manage accounts | `pnpm console -- --open` -- [docs/CONSOLE.md](docs/CONSOLE.md) |
| Choose which login or API key each project / model uses | [docs/ACCOUNTS.md](docs/ACCOUNTS.md), `pnpm accounts list` |
| Put a team on a game I already have (anywhere on this PC) | console > New project > **Attach an existing folder** -- [docs/PROJECTS.md](docs/PROJECTS.md) |
| Understand how an L2 decision reaches me | [docs/APPROVALS.md](docs/APPROVALS.md) |
| Schedule standup / weekly report / security scan ... | [docs/ROUTINES.md](docs/ROUTINES.md), `pnpm seed-routines` |
| Extend the system (modules, extension points, tests) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Back up / restore, host jobs | `scripts/host-jobs.ps1`, `pnpm backup`, `pnpm restore` |
| Why things are the way they are | `docs/decisions/` (ADRs) |

## Layout
- `config/` company, accounts, approval rules, routines, per-project settings (schema-validated); `config/templates/` examples
- `agents/` role prompts per department; `skills/` curated community skills (pinned in `skills/SKILLS-LOCK.yaml`)
- `packages/core/` all logic: pure, unit-tested modules plus the CLIs and the console
- `scripts/` setup, doctor, host jobs; `docs/` guides, ADRs, evidence screenshots, templates
- `data/` (not in git) everything the studio writes at run time: account sessions, users, `roots.yaml`, `reports/` (change reports,
  forecast), `audit/` (hash-chained log), `backups/` (encrypted), `secrets/` (DPAPI-protected backup passphrase). Older installs kept
  reports/audit/backups/.secrets next to the studio; they are moved here automatically the first time the console or a CLI runs.

Third-party sources are cloned to `../vendor/` (pinned, never edited).
**The studio coordinates projects; it does not hold them.** A project repo can live anywhere under a declared root: `../projects/`
(new repos the studio creates) or a workspace root of this machine (`data/roots.yaml`, e.g. the folder with your existing games).
See [docs/PROJECTS.md](docs/PROJECTS.md).

## Everyday commands
```
pnpm check                              typecheck + tests + config + agent prompts
pnpm validate-config                    accounts, projects, routines, profiles
pnpm seed -- --project demo             create/update the project's agents
pnpm setup-project -- --project demo    Paperclip project + git worktrees
pnpm intake ...                         turn a request into issues (levels, reviewers, worktrees)
pnpm merge -- --project demo --issue AIG-1 [--apply]   gate: QA + review + CTO card -> merge
pnpm seed-routines -- --project demo    scheduled routines (created paused)
pnpm console                            live console on http://127.0.0.1:3200
pnpm accounts list | matrix | login <id>
```

## Hard rules
1. Agents only work inside a project repo that is below a declared root (`../projects` or `data/roots.yaml`), never inside or above
   the studio, its data or `../vendor`. Folders in `readOnlyReferences` (e.g. `002_Gem_Dig`) can only be attached `access: read-only`.
   The studio never runs `git init` or writes files in an attached repo.
2. No secrets in files or git. API keys go in Paperclip secrets (encrypted at rest).
3. Subscription logins are for personal use of the unmodified official CLIs only.
4. PowerShell scripts must stay ASCII-only (Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI).
5. Nothing is committed by agents without the CTO asking; commits carry no AI attribution lines.

## Quick check
```
powershell -File scripts\doctor.ps1
```
