# Flow v2: one game = one ROOT folder

Flow v2 replaces "create a repo, hope Unity imports it, start the CTO" with five checked steps. The studio never hand-makes
Unity folders. Start is refused until every blocking check passes. Every step is written to `ROOT/Reports`.

## The ROOT tree

```
ROOT/                                  e.g. D:\Games\GemDig2
|-- Project/                           git repo (base branch, default develop/main); agents work in worktrees of it
|   |-- .claude/                       settings.json (deny push/secrets), agents/<role>.md for the profile
|   |-- skills/                        department skills, copied from the studio (pinned)
|   |-- docs/                          FOLDERS.md, unity-standards.md, departments/<dept>.md (one contract each)
|   |-- design/                        MASTER_BRIEF.md, gdd/GDD.md, PRODUCTION_METHOD.md, REVIEW_RUBRIC.md, REFERENCE.md
|   |-- tools/studio-unity.mjs         test | playthrough | shot | open | create | setup | editor
|   |-- UNITY_PROJECT_<NAME>/          made by the real Unity Editor in step 2 (Assets/_Studio, Assets/_Project, tests)
|   |-- .mcp.json  CLAUDE.md  AGENTS.md  codegraph.json  .gitignore
|-- Modeling/  References/  3D/{Blender,Export,Previews}  Animation/{Blender,Export,Previews}
|-- UI-UX/     Demo UI/  Details/
|-- Screenshots/  playthrough/ (milestone gate)  tasks/<WP-id>/ (evidence per task)
|-- Reports/   CHANGES.md  history.jsonl  checks/ setup/ cto/ milestones/ tasks/ ops/
`-- .studio/   layout.json  _flows/<id>/ (frozen engine copy + config/projects/<id>.yaml)  worktrees/  unity.lock  tmp/
```

`Modeling`, `UI-UX`, `Screenshots` and `Reports` are working folders: they fill up during production. `.studio` is the
studio's runtime for this game: the frozen copy of the ai-studio engine lives there (not in ai-studio), so ai-studio stays clean
and a ROOT can be moved to another PC (declare `ROOT:<id>` in that PC's `data/roots.yaml`).

## One console per game

| Console | Start it with | Shows |
|---|---|---|
| Hub, port 3200 | `start-studio.cmd` or `pnpm console` | the games of this PC (Open each), **Create game**, older projects at `/studio/legacy/` |
| Game, port 3201, 3202... (saved in `ROOT/.studio/layout.json`) | **Open** in the hub, `ROOT\.studio\start.cmd`, or `pnpm console -- --root <ROOT>` | this game only: Overview (2D/2.5D/3D), Setup, Production, Planning, Agents, Progress, Tasks, Team & accounts, Reports |

Games run side by side, each with its own console and dispatcher (they share Paperclip and the accounts' quota). The hub never runs
a studio-layout game's flow; only that game's console does. The previous multi-project console is kept unchanged at
`/studio/legacy/` as a fallback. The web app is built from `packages/console-ui` (Vite + Preact + TypeScript) into
`packages/core/src/console/web-app` (committed, so no build is needed to run it; rebuild with `pnpm ui:build`).

## The steps (all in the console; the commands are for scripting only)

| # | Console | Command line | What happens |
|---|---|---|---|
| 1 | Hub > **Create game**: ROOT by Browse, Unity version + packages, your `.unitypackage`/`.tgz` (drop or Browse, several), Master Prompt (text), GDD file (PDF / .docx / .md, read to text and checked live), MCP optional | `pnpm layout init --root D:\Games\GemDig2 --name "Gem Dig 2" --unity-version 6000.3.23f1 [--base develop] [--brief-file b.md] [--gdd-file g.md]` | ROOT tree, Project repo with docs/skills/agents, first commit, config in `.studio`, own console port, `ROOT/.studio/start.cmd`, packages copied to `.studio/imports` (outside git), the GDD original kept in `design/gdd/`. Adds only what is missing. |
| 2 | Setup > **Create / Update Unity project** (more packages can be dropped here later) | `pnpm layout unity <id>` | The exact Unity editor, batch mode, no window: `-createProject`, packages (`Client.AddAndRemove`, `.tgz` as `file:`), each `.unitypackage` with `-importPackage`, studio tools (`Assets/_Studio`), skeleton + tests, runs EditMode tests, commits. |
| 3 | Setup > MCP (optional) | `pnpm layout mcp <id>` | Status only. UnityMCP works when the Client has opened the Editor; the studio never opens Unity or Blender. |
| 4 | Setup > Brief & GDD | edit `design/` | The input check names every missing section (see below). |
| 5 | Setup > **Run check**, **Start production** | `pnpm layout check <id>` | Preflight (below). Each fix hint names the console button. Start runs the same check and refuses on any blocking problem. Writes `Reports/checks/<time>-preflight.md`. |

Unity and Blender are headless for the whole flow: `tools/studio-unity.mjs` (test, playthrough, shot, import) and
`tools/studio-blender.mjs` (render, turntable, export FBX/GLB, run a script) make every screenshot and export.

## Steering a running game

Planning (and Agents) show for each card what it waits for, what it unblocks, its agent/account/runs/retries/review FAILs/checks,
the CTO direction and the last error. Per card (`POST /studio-api/flow/card {project, identifier, do}`, stored in `control.json`, read
by the dispatcher each tick; the console never writes `state.json`):
- `hold` / `release`: no new run while held.
- `unpark`: a parked card (3 failed runs, 2 review FAILs, run cap) runs again with its counters reset.
- `note` + `text`: an instruction about that card only, sent as a Client message; the CTO turns it into a direction for the card
  (same spend/publish filter as every direction).

## What the input must contain (strict check)

Master Brief: **Game**, **Platform & engine** (with the exact version), **Scope of this run**, **Out of scope**, **Definition of done**.

GDD: **Core loop**, **Rules & numbers** (with numbers), **Win / lose**, **Controls**, **Screens & UI**, **Content list**
(counted), **Acceptance criteria** (at least 3 list items, AC-1...), **Milestones** (playable builds, not documents).
Art direction and Audio are optional (warning only). Headings match in English or Vietnamese (`Vòng lặp`, `Luật`, `Nghiệm thu`...).
A section whose body is empty or contains `TODO` counts as missing. With `flow.inputCheck: strict` (the default for layout games)
the dispatcher also refuses to plan on incomplete input.

## Preflight (Check / Start)

Blocking: paths pass the guard; Project is a git repo with a first commit, on the base branch, clean; the Unity project exists
(created by the editor) and its editor version is installed; `tools/studio-unity.mjs` and `Assets/_Studio` present; Library/Temp
not tracked; a QA command; every required input section; for each role active in the current phase, its CLI is installed and its
account is signed in; Paperclip is reachable. Warnings: missing standard folders, version mismatch, Test Framework or MCP package
missing, fallback accounts, MCP servers down, optional GDD sections.

## What the CTO is asked (planner.ts)

The prompt is engine-neutral; the game's own method comes from `design/PRODUCTION_METHOD.md` (`flow.method`), the generic one
otherwise. Binding rules in the prompt:

- **Plan scope**: detail only the current phase; later phases are at most 3 outline items each, or none. Respect "Out of scope".
- **No paper**: no item whose output is only a document, plan, spec, report, ADR, checklist or review. The GDD is the spec.
- **Evidence**: every item names the acceptance criterion it moves (AC-n), the files/folders it changes, and how a human sees
  the result (test name, scene, image path). Visual items list their images in `review`.
- Phase completion: accept the phase and detail the next one, or set `allDone` when the definition of done is met, or add
  corrective items. A phase cannot be accepted without detailing what comes next.
- Context given: layout folders, engine and commands, milestone gate result, board with parked reasons, last 30 merged items with
  files, test and review tails, the Client input and messages.

Workers get: the item, the worktree, the QA command, the shared folders (references, 3D, animation, UI, their screenshot folder),
"deliver the change, not paper" (no report files; notes go in the issue comment; every code change has a test, every visual change
a screenshot path), commit prefix, then the role instructions.

## Loop guards (guards.ts, engine.ts)

| Guard | Rule |
|---|---|
| Error classes | quota -> wait for the reset; **down** (CLI missing `ENOENT`, not signed in, 401, bad key) -> the account is out for 30 min and the request moves to the fallback at once |
| Project breaker | the same project-level error 5 times in a row -> the project pauses itself, pauses its agents, writes `Reports/ops/...Auto-paused...`; the console shows why; Start clears it |
| Card breaker | the same error 3 times in a row on one card -> the card is parked with the reason |
| Review | CONCERNS merge with the findings logged as debt; a FAIL gets one revision round; a second FAIL **parks** the card (never merged) |
| Run caps | 8 runs per card; 12 runs per backlog item across re-issues; `flow.maxRunsPerHour` (40) wake-ups per project per hour |
| L2 | changes to GDD, ProjectSettings, Packages always need the CTO's decision (milestones no longer auto-approve) |
| Push | never, unless `flow.push: true` |
| QA scope | the test command runs when a change touches `flow.testPaths` (default: the Unity folder); no more hard-coded project names |

Parked cards and down accounts are listed on the project page. Any new Client message or input unparks every card.

## Reports (history of every step)

`ROOT/Reports/CHANGES.md` is the readable log; `history.jsonl` one JSON line per event; one Markdown file per step in
`checks/` (preflight), `setup/` (layout, Unity), `cto/` (each plan with reply and items), `milestones/` (gate runs), `tasks/`,
`ops/` (auto-pauses, parked cards). Projects without a layout keep `${DATA}\reports\<id>`.

## Not verified on a real machine yet

The Unity side (`tools/studio-unity.mjs`, `Assets/_Studio/Editor/StudioBatch.cs`, the test assemblies) is written against the
documented Unity batch-mode and Package Manager APIs but has not been run against a Unity editor in this change. Run step 2 on a
scratch ROOT first and read `Reports/setup/` if it fails.
