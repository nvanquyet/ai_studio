# Review rubric - {{NAME}}

The independent reviewer adds these MUST rules to its standard rubric. Each one is an acceptance criterion.

- MUST: C# compiles with no warnings added by this change; EditMode tests for the logic it touches are green.
- MUST: gameplay numbers come from data (ScriptableObject or JSON), never literals in gameplay code.
- MUST: no FindObjectOfType / GameObject.Find in Update; no allocations per frame in gameplay loops.
- MUST: new assets live under {{UNITY}}/Assets/_Project/ with the folder named in docs/FOLDERS.md.
- MUST: visual work matches its reference image (silhouette, proportions, palette) and is readable at the size the game shows it.
- MUST: a screen or scene change comes with a screenshot from `node tools/studio-unity.mjs playthrough` or `shot`.
