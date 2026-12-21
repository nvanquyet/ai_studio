# QA lane - {{NAME}}

- **Input:** a merged slice or a milestone.
- **Output:** EditMode/PlayMode tests in `{{UNITY}}/Assets/_Project/Tests`, the scripted playthrough
  (`Assets/_Project/Scripts/Editor/Playthrough.cs`, `{{NAMESPACE}}.Editor.Playthrough.Run`), screenshots in ROOT/{{SCREENSHOTS}}/.
- **Done when:** `{{PLAYTHROUGH}}` passes and the screenshots show each acceptance criterion.
- **Never:** test plans or bug reports as files; bugs go to the issue comment.
