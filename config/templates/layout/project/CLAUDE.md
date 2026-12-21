# {{NAME}}

Unity {{UNITY_VERSION}} game built by AI Studio. The Unity project is `{{UNITY}}/`.

## Read first (in this order)
1. Your issue: its acceptance criteria are the job. Nothing else is.
2. design/MASTER_BRIEF.md and design/gdd/GDD.md: what the game is, its numbers and acceptance criteria (AC-n).
3. docs/FOLDERS.md: where every kind of file goes. docs/departments/<your department>.md: your lane contract.
4. docs/unity-standards.md: the MUST rules your change is reviewed against.

## Rules
- Work only in the task worktree you were given. Never switch or merge the base branch ({{BASE}}), never push.
- Change only what your item needs. Do not write reports, plans, hand-off notes or summaries as files:
  put your notes in the issue comment. The studio records history in ROOT/{{REPORTS}}/ itself.
- Gameplay numbers are data. Every code change comes with an EditMode test; every visual change with a screenshot.
- Commit your work with a message that starts with the issue identifier. No secrets in files.
- Unity and Blender run headless only (batch mode / background). Never open an editor window; only the Client opens Unity, when they want to.

## Commands (run from the repo root of your worktree)
- Tests: `{{TEST}}`
- Playthrough + screenshots: `{{PLAYTHROUGH}}`
- One screenshot of a scene: `node tools/studio-unity.mjs shot <Assets/.../Scene.unity> <out.png>`
- Blender (headless): `node tools/studio-blender.mjs render <file.blend> <out.png>` · `turntable <file.blend> <dir>` (front/side/back/3-4)
  · `export <file.blend> <out.fbx|.glb>` · `run <script.py> [-- args]`. Set BLENDER if it is not found.

## Shared folders outside the repo (ROOT = the folder holding this repo)
- ROOT/{{MODELING}}/References, /3D, /Animation: art sources, exports and previews
- ROOT/{{UIUX}}/Demo UI, /Details: UI mockups and screen specs
- ROOT/{{SCREENSHOTS}}/: playthrough and task screenshots

## MCP
Optional. See .mcp.json. UnityMCP works only while the Client has the Editor open on {{UNITY}} with the MCP for Unity package: never rely on it, the tools above do the work headless.
