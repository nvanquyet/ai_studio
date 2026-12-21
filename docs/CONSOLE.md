# Console (the one web)

> Since flow v2 the console at `/studio/` is the new app (`packages/console-ui`): a hub on port 3200 and one console per game
> (see [FLOW-V2.md](FLOW-V2.md) and [SETUP-NEW-MACHINE.md](SETUP-NEW-MACHINE.md)). This page describes the previous console, kept
> unchanged at `/studio/legacy/` for projects made before the studio layout.

Run `pnpm console -- --port 3200` or `START-STUDIO.cmd`. Open [the Client workspace](http://127.0.0.1:3200/studio/). The authenticated root opens the workspace. Paperclip is available in the advanced tab.

Read [Client flow](CLIENT-FLOW.md) for the Start and Pause behavior.

## Sign-in
Users live in `data/users.json` (scrypt hashes). First visit creates the **owner**; owners add **viewers** (read-only) under Users & access. Sessions are HttpOnly cookies; writes also need the per-run token. `--no-auth` exists for local screenshots only.

## Layout
The header selects one project. Overview shows production progress, account usage, the dependency graph and CTO messages. Use Brief & references to update inputs. Tasks shows issue details and review evidence. Approvals covers payments and publication.

## New project wizard
Two ways in (see [PROJECTS.md](PROJECTS.md)):
- **Create a new repo**: Basics (name, id, brief, which root to create it under) -> Engine (Unity / Unreal / Godot / Web, version, MCP servers, QA command) -> Design docs (paste or load a GDD, team profile) -> Review. Creates `../projects/_flows/<id>/config/projects/<id>.yaml`, the repo under the chosen root (CLAUDE.md, AGENTS.md, docs/GAME.md, design/gdd, docs/architecture, production/session-state, .mcp.json, codegraph.json, engine .gitignore, git init), the Paperclip project and the agents.
- **Attach an existing folder**: path -> Check folder (git, branch, engine incl. a Unity project in a sub-folder, root, problems; `POST /studio-api/projects/inspect`, reads only) -> name, id, QA command, profile -> Attach (`POST /studio-api/projects/attach`). The project configuration and runtime are created outside the attached folder. "Watch only" makes it `access: read-only`.

Engine presets and detection live in `src/console/newProject.ts`.

## Deep links
`/studio/?static=1&project=<id>&tab=<page>&mode=2d|25d|3d` (static=1 turns the live stream off).
