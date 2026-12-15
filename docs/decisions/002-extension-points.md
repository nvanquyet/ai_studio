# 002 - Paperclip extension points and what we build ourselves

Status: ACCEPTED as design input. Source: read-only study of `vendor/paperclip` v2026.1207.0
(by a research subagent, paths cited below). **Nothing here was run yet**: items marked
`[verify]` become spikes P0.6-P0.8 before the dependent phase starts.

> Note (2026-12-15 cleanup): the `scripts/spike-*.mjs` files cited below were removed; they stay in git history (commit `6dae461`).

## Verdicts

| # | Feature | Verdict | Use |
|---|---|---|---|
| 1 | CTO gate | native per issue; no label/path policy; no synchronous veto | `executionPolicy` approval stage (user participant = CTO), set by OUR intake at issue creation, plus a merge gate (below) |
| 2 | Cross-department review | native `review` stage with agent participant | our intake picks a reviewer agent of a different provider and writes it into `executionPolicy.stages` |
| 3 | Worktree per task | native, experimental flag, needs local git checkout | enable flags + project `executionWorkspacePolicy` `[verify on Windows]` |
| 4 | Plugins | native, alpha, trusted code; UI `page` slot, jobs, events, `ctx.db` read of core tables | forecast + preview + security plugins |
| 5 | Forecast data | data native (`heartbeat_runs`, `cost_events`, issue timestamps); native Work Timeline shows history only, no ETA | plugin computes velocity/ETA |
| 6 | Routines | native (`POST /companies/{id}/routines`, cron triggers) | standup, weekly report, backup, scans |
| 7 | Budgets | native, BUT `subscription_included` usage counts 0 cents | budgets only bite for api_key agents; subscription agents need our concurrency/turn caps |
| 8 | Company as files | native `agentcompanies/v1-draft` (`COMPANY.md`, `AGENTS.md`, `.paperclip.yaml`) | later; API seed first because it is already proven |
| 9 | Skills | native: `POST /companies/{id}/skills/import`, `POST /agents/{id}/skills/sync` | per-department skill sets |
| 10 | Secrets | native: `POST /companies/{id}/secrets`, `secret_ref` by UUID in `adapterConfig.env` | api_key departments; seed creates secrets first |

Evidence (all under `vendor/paperclip`): `docs/guides/execution-policy.md`; `docs/api/issues.md` (Update Issue);
`packages/shared/src/constants.ts` (`APPROVAL_TYPES` ~870, `PLUGIN_CAPABILITIES` ~1529, `PLUGIN_EVENT_TYPES` ~1899, `PLUGIN_DATABASE_CORE_READ_TABLES` ~1653);
`doc/plugins/PLUGIN_SPEC.md`, `PLUGIN_AUTHORING_GUIDE.md`, `LOCAL_PLUGIN_DEVELOPMENT.md`;
`packages/shared/src/validators/project.ts:26-40` (`executionWorkspacePolicy`);
`docs/guides/board-operator/experimental-features.md`; `docs/api/costs.md`; `docs/api/routines.md`;
`docs/companies/companies-spec.md`; `docs/guides/agent-developer/skills-store.md`; `docs/api/secrets.md`;
`ui/src/pages/Timeline.tsx` + `GET /api/companies/{id}/timeline`.

## What contradicts the earlier "Paperclip covers ~70%" assumption
1. The approval gate exists but only **per issue** (`executionPolicy`). No label/path/project template, and the plugin SDK
   `ctx.issues.update` cannot set `executionPolicy`. Plugin events are async, at-least-once; there is **no veto hook**.
2. Only four approval types exist (`hire_agent`, `approve_ceo_strategy`, `budget_override_required`, `request_board_approval`).
   Plans use the issue-thread `request_confirmation` interaction with `resolverPolicy: "human_only"`.
3. Work Timeline (Gantt of past runs) is native; ETA/velocity/planned schedule is not.
4. Subscription-billed agents never move budgets (0 cents).
5. Native Windows is not documented for the managed install or local-path plugin install `[verify]`.
6. Plugin system is alpha; plugin UI is trusted same-origin code.

## Design decisions that follow

### D1. The real gate is the MERGE, not the issue status
Agents work only in isolated git worktrees/branches, so nothing reaches the main branch until our **merge step** runs.
The merge step (a script the Engineering lead agent must call, plus a Paperclip `process`/plugin hook) does:
`git diff --name-only <base>...<branch>` -> `classifyChange(rules, {changedPaths, labels, budgetRatio, securitySeverity})`.
- L0 -> merge automatically after QA + Security pass.
- L1 -> merge after the cross-review stage is approved.
- L2 -> do NOT merge; open a human-only `request_confirmation` on the issue and set it to `in_review` for the CTO.
This removes the "agent already marked it done" window: `done` without a merge changes nothing on main.

### D2. Intake service (our own thin layer, REST only)
`ai-studio` ships an intake script/CLI that creates issues through `POST /api/companies/{id}/issues` and, from labels known at
creation time, attaches `executionPolicy.stages`:
- `review` stage: reviewer = an agent of a reviewing department (from `studio.yaml reviewers`), preferring a different provider.
- `approval` stage with `{type: "user", userId: <CTO>}` when the classifier already says L2 from labels/budget.
Local trusted mode needs no auth, so this works today. It is also the single place where idempotency is handled (unique titles).

### D3. Plugins stay small and read-mostly
- `studio-forecast`: `page` slot (Gantt/ETA/upcoming) reading `heartbeat_runs`, `cost_events`, `issues` via `ctx.db` core-table whitelist.
- `studio-gates` (events): on `agent.run.finished`/`issue.updated`, run the path classifier on the worktree diff and, for L2, move the issue to
  `blocked`/`in_review` + post `request_confirmation`. Defence in depth behind D1, not the primary gate.
- `studio-security`, `studio-preview`: as planned.
Plugin install: `POST /api/plugins/install {packageName: <abs path>, isLocalPath: true}` (needs instance admin) `[verify on Windows]`.
Pre-build with `pnpm build`; the plugin SDK is taken from `vendor/paperclip/packages/plugins/sdk` via `--sdk-path` (npm availability unverified).

### D4. Budget and rate limits for subscription agents
Paperclip budgets only count api_key usage. For subscription departments we enforce, in our own layers:
`maxConcurrent` per department and per provider (`studio.yaml providers`), `maxTurnsPerRun` and `timeoutSec` in `adapterConfig`,
and a plugin/report that counts runs per provider per day. Finance reports show both "cents" (api_key) and "runs/tokens" (subscription).

### D5. Skills and company definition
Use the skills API (`skills/import` from a path under an approved root, then `agents/{id}/skills/sync`). Because local import only
accepts the company managed-skill dir or a project workspace `cwd`, our curated `ai-studio/skills/` must be copied/linked into an
approved location by the seed script `[verify]`. Company-as-files import is a later optimisation.

### D6. Windows risks carried forward
Worktrees with Unity-size projects are slow (`provisionCommand` matters). Plugin local-path install on Windows is undocumented.
Both are spiked before P4/P5/P7 depend on them.

## New spikes before the dependent phases (add to P0)
- P0.6 Enable `enableIsolatedWorkspaces` (+ByDefault), create a project with `executionWorkspacePolicy` `git_worktree` on a throw-away git repo in
  `projects/sandbox-git`, assign an issue to a `claude_local` agent, confirm the branch/worktree is created and the main branch is untouched.
- P0.7 Create an issue with `executionPolicy` = approval stage (user participant). Confirm the agent's `done` becomes `in_review`, that the agent
  cannot advance it, and that approving as the board user completes it. Same for a `review` stage with a second agent.
- P0.8 Build and install a hello-world plugin from a local path on Windows (page slot + one event subscription).
- P0.9 Create a secret via API and bind it as `secret_ref` in `adapterConfig.env`; run a `process` agent that prints whether the variable is set (not its value).
Outcomes are appended to this ADR. If P0.7 fails, the merge gate (D1) becomes the only gate and the review stage is replaced by a review sub-issue.

## Spike outcomes

### P0.7 executionPolicy review + CTO approval: PASS (2026-12-14, `scripts/spike-policy.mjs`)
Issue created with stages `review(agent reviewer) -> approval(user local-board)`. Observed:
`todo/worker` -> `in_progress/worker` (25 s) -> `in_review/reviewer, stage=review` (43 s, runtime rewrote the worker's "done")
-> `in_review/user:local-board, stage=approval, pending` (55 s, reviewer agent approved by itself) -> board PATCH `done` + comment -> `done`.
So: (a) an agent cannot finish an issue that has a policy, (b) the reviewer can be a different agent (hence different adapter/model),
(c) the CTO stage parks the issue on the human until the dashboard/API decision, (d) `userId` of the local board is `local-board`.
Not tested: change-request loop, negative test with an agent token trying to advance (needs an agent API key).
Consequence: D2 (intake attaches `executionPolicy`) is confirmed as the primary per-issue gate.

### P0.6 git worktree per task on native Windows: PASS (`scripts/spike-worktree.mjs`)
`PATCH /api/instance/settings/experimental {enableIsolatedWorkspaces:true}` then a project created with
`workspace:{sourceType:"git_repo", cwd, defaultRef:"main", isPrimary:true}` and
`executionWorkspacePolicy:{enabled:true, defaultMode:"isolated_workspace", workspaceStrategy:{type:"git_worktree", baseRef:"main", branchTemplate:"{{issue.identifier}}-{{slug}}"}}`.
An issue (SPI-6) assigned to a `claude_local` agent ran in ~30 s: Paperclip created branch `SPI-6-add-feature-txt-<id>` and a worktree at
`<repo>/.paperclip/worktrees/<branch>`; `feature.txt` exists ONLY in the worktree; `main` still at the init commit and its checkout has no `feature.txt`.
Lessons that change the design:
1. Worktrees are created **inside the repo** (`.paperclip/`), so the main checkout shows `?? .paperclip/`. Set `workspaceStrategy.worktreeParentDir`
   to a folder outside the repo (e.g. `projects/_worktrees/<project>`), or add `.paperclip/` to `.git/info/exclude`. Seed script does the former.
2. The agent's work is **uncommitted** in the worktree (`git log main..branch` is empty). The merge step (D1) must therefore take the changed-path set from
   `git -C <worktree> diff --name-only <baseRef>` PLUS `git ls-files --others --exclude-standard`, run the classifier, then commit and merge only if allowed.
   (Alternative: instruct agents to commit; do not rely on it.)
3. Execution workspace is attached to the issue (`executionWorkspaceId`) and is durable until a human archives it: teardown/cleanup belongs in the merge step.
4. Not tested: two issues in parallel on one project, Unity-sized repos (`provisionCommand` for Library cache), `branchTemplate` collisions, git LFS.

### P0.9 secrets via `secret_ref`: PASS (`scripts/spike-secret.mjs`)
`POST /companies/{id}/secrets {name,value}` -> `id`; `adapterConfig.env.X = {type:"secret_ref", secretId, version:"latest"}` on a `process` agent:
the child process saw the variable (length 28 = the test value) and `GET /companies/{id}/secrets` did not return the value.
The seed script therefore creates secrets first (names from `studio.yaml secretRef`) and substitutes ids. Values are asked from the user at seed time, never stored in files.

## Still unverified (do before the dependent phase)
- P0.8 local-path plugin install on Windows (needed by P5/P7/P8). `POST /api/plugins/install {packageName:<abs path>, isLocalPath:true}`.
- API-key mode of `claude_local` (needs a key), `codex_local`, `gemini_local`, `hermes_local` (need CLIs/logins).
- Negative gate test with an agent token trying to advance a stage it does not own.

## P4 results (verified live, 2026-12-14)

Flow run on project `demo` (company "AI Game Studio"): `intake` -> worktree -> worker -> cross-review -> merge gate -> merge.

| Step | Result |
|---|---|
| `setup-project` creates the Paperclip project with `git_worktree` policy and `worktreeParentDir` outside the repo | PASS. Worktree appeared in `projects/_worktrees/demo/`, main checkout stayed clean |
| `intake` picks assignee = department lead, reviewer on a different provider (engineering/codex -> QA/claude), adds CTO stage for L2 labels | PASS (dry run for L1 and L2 on live agents) |
| Codex worker produced the file in its worktree | PASS |
| Codex worker marked the issue done | **FAIL, environment**: Codex sandbox on Windows cannot reach `http://127.0.0.1:3100` (even `curl /agents/me` fails). Sandbox NOT disabled on purpose (it is the only thing stopping a worker writing outside the project) |
| Workaround: board-side finalize (`PATCH /issues/{id} {status:"done",comment}` as board) | PASS. Runtime rewrote it to `in_review` with the QA lead as reviewer |
| Claude reviewer approved, issue `done`, `executionState.completed` | PASS |
| `merge --apply`: QA command in worktree, gate verdict, commit, `--no-ff` merge | PASS. Merge commit on main, repo clean |
| Runtime junk (`.claude/settings.local.json`) was in the worktree | Found by the live run. Now excluded from diff and commit; secret-like files are a hard block at every level |
| Issue labels | Paperclip stores label ids, not names. Intake now creates labels (`ensureLabels`) and sends `labelIds` |

Decisions taken:
- **D1.1** Codex/other sandboxed workers do not need to call back. The orchestrator (board) finalizes a worker that left output in its worktree. Claude workers call back themselves.
- **D1.2** The gate never trusts agent text: it reads the diff from git, runs the project's test command itself, and reads review state from the issue's `executionState`.
- **D1.3** `FORBIDDEN_PATHS` (.env, keys, pem, secrets/) block a merge even with CTO approval; remove the file and retry.
- Exit codes of `merge`: 0 ok, 3 waiting for CTO, 4 blocked, 2 usage.

Still unverified: two issues in parallel on one project; a Unity-sized worktree; an L2 issue found by path only (not by label), which `merge` holds at `wait_cto` until the CTO runs it with `--cto-approved`.
