# ADR 005: Projects live outside the studio

Status: accepted (2026-12-15).

## Context
The studio is the company's management and agent-coordination console. Until now it also assumed it *held* the games: every project repo had to
sit under `Personal/projects`, the wizard could only create new repos there, the worktree folder was derived two different ways
(`projectSetup.ts` and `features.ts`), `main` was hard-coded as the base branch, and the reference game `002_Gem_Dig` was denied globally.
The real games of this machine sit next to the studio (`WorkSpace/<Game>`), are mostly not git repos yet, and keep the Unity project in a
sub-folder (`Unity_Project_<Game>/`).

## Decisions
1. **Declared roots instead of one projects folder.** Agents may work below `${PROJECTS}` or a workspace root listed in `data/roots.yaml`
   (per machine, not in git). Config writes `${ROOT:<name>}`, so it stays portable; an unknown root is a load error that names the file.
   The allowlist stays: a repo outside every root is refused.
2. **Protected paths, checked both ways.** A repo may be neither inside nor *above* the studio install, its data folder or `../vendor`
   (a workspace root contains the studio, so "above" matters).
3. **`mode: managed | attached`.** Only managed repos are initialised or scaffolded. An attached repo is never `git init`-ed or written to by the
   studio; a folder that is not a git repo cannot be attached for agents (the user makes the first commit, with an engine `.gitignore`).
4. **`access: write | read-only`.** Read-only projects are watched (status, secret scan, reports) with no agents, tasks or merges, and may point at a
   `readOnlyReferences` folder. This replaces "the reference game cannot be a project at all".
5. **`baseBranch` and `worktreeDir` per project**, one helper (`worktreeDirOf`) for setup, console and gate. Default worktree folder stays
   `${PROJECTS}/_worktrees/<id>`: outside every repo, and not in the studio's data folder (which holds account sessions).
6. **Attach flow in the console** (`inspect` reads only, `attach` writes only the project file and, if needed, the new root).

## Consequences
- Existing config keeps working (all new fields have defaults; `demo` is unchanged).
- The wizard's id rule now equals the schema's (it used to accept ids such as `2048-clone` that then broke config loading for every page).
- Follow-up (same week): the studio's own runtime data (`../reports`, `../audit`, `../backups`, `../.secrets`) moved under `data/`
  (`ops/studioData.ts`, automatic one-time move, never merging into a non-empty folder). The workspace now holds only `ai-studio`, `vendor`
  and `projects`.
- Still open: routines write their reports into the game repo (`reports/...`), which an attached repo may not want.
