# 3D modelling lane - {{NAME}}

- **Input:** an asset with its reference images in ROOT/{{MODELING}}/References/<asset>/.
- **Output:** `.blend` in ROOT/{{MODELING}}/3D/Blender/<asset>/, FBX + textures in ROOT/{{MODELING}}/3D/Export/<asset>/,
  turnaround renders (front, side, back, 3/4) in ROOT/{{MODELING}}/3D/Previews/<asset>/,
  and the FBX copied into `{{UNITY}}/Assets/_Project/Art/Models/<asset>/` in your worktree.
- **Tools:** headless Blender through `node tools/studio-blender.mjs` (`run <script.py>` to build, `turntable` for the 4 previews,
  `export` for the FBX). Never open the Blender window. Blender MCP only if the Client connected it.
- **Done when:** previews match the reference; the import lane can use the FBX without fixes.
