# Folders - {{NAME}}

```
ROOT/
  {{PROJECT}}/                        this git repo (you work in a worktree of it)
    .claude/                          Claude Code settings and role agents
    skills/<department>/<skill>/      skills per department
    docs/                             this folder: standing references only
    design/                           MASTER_BRIEF.md, gdd/GDD.md, PRODUCTION_METHOD.md, REVIEW_RUBRIC.md, REFERENCE.md
    production/backlog.json           the CTO's plan (written by the studio, never by hand)
    tools/studio-unity.mjs            test / playthrough / shot
    {{UNITY}}/                        the Unity project
      Assets/_Project/Scripts/Runtime/   game code ({{NAMESPACE}} namespace, {{NAMESPACE}}.Runtime.asmdef)
      Assets/_Project/Scripts/Editor/    editor tools for the game
      Assets/_Project/Tests/EditMode/    EditMode tests ({{NAMESPACE}}.Tests.EditMode.asmdef)
      Assets/_Project/Scenes/            Main.unity and other scenes (all in Build Settings)
      Assets/_Project/Prefabs/           prefabs
      Assets/_Project/Data/              ScriptableObjects and JSON with the GDD numbers
      Assets/_Project/Art/Models|Animations|Textures|Materials|UI   imported art
      Assets/_Studio/Editor/             studio batch tools (playthrough, screenshots, setup) - do not edit
  {{MODELING}}/References/<asset>/    reference images (front, side, back, 3/4)
  {{MODELING}}/3D/Blender|Export|Previews/<asset>/
  {{MODELING}}/Animation/Blender|Export|Previews/<asset>/
  {{UIUX}}/Demo UI/<screen>.png       mockups
  {{UIUX}}/Details/<screen>.md        screen specs
  {{SCREENSHOTS}}/playthrough/        milestone gate screenshots
  {{SCREENSHOTS}}/tasks/<WP-id>/      task evidence screenshots
  {{REPORTS}}/                        history of every step (written by the studio)
  .studio/                            studio runtime (never edit)
```

## Naming
- Folders and assets: PascalCase (`GemBlue`, `PlayerIdle`). Scenes: `Main`, `Level01`.
- Per-asset folders use the same name in every place: References/GemBlue, 3D/Blender/GemBlue, Art/Models/GemBlue.
- Task screenshots: `{{SCREENSHOTS}}/tasks/<WP-id>/<what>.png`.
