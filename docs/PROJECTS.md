# Projects: where they live and how the studio reaches them

The studio is the company's management console. It **coordinates** game projects; it does not have to **contain** them.
A project is one file, `config/projects/<id>.yaml`, that points at a repo somewhere on this PC.

## Two kinds of repo
| `mode` | What it is | What the studio may do to the folder |
|---|---|---|
| `managed` | A repo the studio created (New project > Create a new repo) | `git init`, scaffold (CLAUDE.md, docs, design/...), first commit |
| `attached` | A game you already have (New project > Attach an existing folder) | **Nothing.** No `git init`, no files, no commits. Only agents working in task worktrees, and merges through the gate |

| `access` | Agents, tasks, merges | Typical use |
|---|---|---|
| `write` (default) | yes | a game the team works on |
| `read-only` | no; shown in the console only (repo status, secret scan, change report) | a finished reference game such as `002_Gem_Dig` |

`baseBranch` (default `main`) is the branch tasks start from and merge into; the attach flow reads it from the repo.
`worktreeDir` (default `${PROJECTS}\_worktrees\<id>`) is where per-task worktrees go: always outside the repo, never inside the studio.

## Where a repo may be: declared roots
Agents may work only below a **declared root**:
- `${PROJECTS}`: the studio's own projects folder (`../projects`, or `STUDIO_PROJECTS_ROOT`);
- a **workspace root** of this machine, listed in `data/roots.yaml` (not in git, so the config stays portable):
  ```yaml
  roots:
    workspace: D:\path\to\WorkSpace
  ```
  Project files then write `repo: ${ROOT:workspace}\HoleFit`. Attaching a folder that is under no root adds its parent as a root
  (the wizard says so before you confirm).

Always refused, whatever the roots (`pathGuard.ts`):
- a repo inside or **above** the studio install, its data folder or `../vendor` (pointing a project at `WorkSpace\Personal` would hand agents the studio);
- a root itself (a project is one repo, not a whole workspace);
- a `readOnlyReferences` folder with `access: write`;
- a `worktreeDir` inside the repo.
`pnpm validate-config` lists every path problem; the console's All projects page shows them per project.

## Attaching an existing game
1. Make it a git repo if it is not one yet (the studio will not do it for you): `git init`, a `.gitignore` for the engine
   (Unity: `Library/ Temp/ Obj/ Build/ Logs/ UserSettings/`), first commit.
2. Console > New project > **Attach an existing folder** > paste the path > **Check folder**. It shows git/branch, the engine
   (also when the Unity project is in a sub-folder such as `Unity_Project_X/`), the root, and any problem.
3. Name, id, QA command, team profile > **Attach project**. Then the project page: Register in Paperclip, Create agents.
4. Add a `CLAUDE.md` / `AGENTS.md` to the repo yourself if it has none: agents read it first.

To only watch a folder (no git needed), choose **Watch only** (`access: read-only`).

## Studio layout games (flow v2)
A new Unity game is best created as a studio layout: one ROOT folder holding `Project/` (the repo), `Modeling/`, `UI-UX/`,
`Screenshots/`, `Reports/` and `.studio/` (its config and frozen engine copy). ROOT is registered as the workspace root
`ROOT:<id>`, so the project config (`ROOT/.studio/_flows/<id>/config/projects/<id>.yaml`) uses `${ROOT:<id>}` and moves with the
folder. Steps and rules: [FLOW-V2.md](FLOW-V2.md).

## Command line
```
pnpm layout init --root <dir> --name "<Game>" --unity-version <ver>   studio layout (flow v2), step 1
pnpm layout unity <id> | mcp <id> [--start] | check <id>              steps 2, 3 and the preflight
pnpm validate-config                         path problems per project
pnpm setup-project -- --project <id>         Paperclip project + worktree folder (attached repos must already be git repos)
pnpm seed -- --project <id>                  agents (none for read-only projects)
```
