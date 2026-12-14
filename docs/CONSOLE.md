# Console (the one web)

`pnpm console -- --port 3200` (or `START-STUDIO.cmd`). One port: the console at `/studio/`, Paperclip's own UI proxied at `/` (also the "Paperclip (advanced)" page).

## Sign-in
Users live in `data/users.json` (scrypt hashes). First visit creates the **owner**; owners add **viewers** (read-only) under Users & access. Sessions are HttpOnly cookies; writes also need the per-run token. `--no-auth` exists for local screenshots only.

## Layout
Sidebar: project switcher (dropdown, + New project) then Project pages (Overview, Studio view 2D/2.5D/3D, Tasks, Approvals, Timeline & ETA, Team, Change report, Routines), Company (Accounts & API keys, Usage & budget, Skills, Security, Activity), System (All projects, Backup & audit, Users & access, Paperclip).

## New project wizard
Basics (name, id, brief) -> Engine (Unity / Unreal / Godot / Web, version, MCP servers, QA command) -> Design docs (paste or load a GDD, team profile) -> Review. Creates `config/projects/<id>.yaml`, the repo under `Personal/projects/<id>` (CLAUDE.md, AGENTS.md, docs/GAME.md, design/gdd, docs/architecture, production/session-state, .mcp.json, codegraph.json, engine .gitignore, git init), the Paperclip project and the agents. Engine presets live in `src/console/newProject.ts`.

## Deep links
`/studio/?static=1&project=<id>&tab=<page>&mode=2d|25d|3d` (static=1 turns the live stream off).
