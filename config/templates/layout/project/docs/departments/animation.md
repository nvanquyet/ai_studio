# Animation lane - {{NAME}}

- **Input:** an imported model and the clip list from the GDD.
- **Output:** rig and clips in ROOT/{{MODELING}}/Animation/Blender/<asset>/, FBX clips in .../Export/<asset>/,
  preview frames in .../Previews/<asset>/, clips imported under `{{UNITY}}/Assets/_Project/Art/Animations/<asset>/`.
- **Tools:** `node tools/studio-blender.mjs run <rig_or_clip.py>`, `render <file.blend> <png> --frame N` for frame previews,
  `export <file.blend> <clip.fbx>`. All headless.
- **Done when:** the Animator plays each clip in the scene (screenshot or frame previews).
