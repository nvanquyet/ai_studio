# Production method - {{NAME}}

The CTO plans by this file. It is project-specific: edit it to change how the studio builds this game.

## Vertical slices
Build in thin slices. Each slice is runnable and checked before the next one starts:
1. Code + test skeleton: the rules from the GDD as plain C# with EditMode tests, compiled and green.
2. Scene with primitives: the Main scene playable in the Editor with cubes/quads, one screenshot from the playthrough.
3. Full loop: start -> play -> win/lose -> result screen, driven by the playthrough command.
4. Real assets replacing primitives (models, sprites, UI), one asset per item.
5. Animation, feedback and polish.

## Lanes (work in parallel, one owner each, at most two open items per lane)
| Lane | Department | Produces | Hands to |
|---|---|---|---|
| CODE | engineering | C# under {{UNITY}}/Assets/_Project/Scripts + tests | UI PREFABS, QA |
| REFERENCE / UI MOCKUP | art-2d | PNG in {{MODELING}}/References/<asset>/ and {{UIUX}}/Demo UI/ | 3D MODELS, UI PREFABS |
| 3D MODELS | art-3d | .blend in {{MODELING}}/3D/Blender, FBX in {{MODELING}}/3D/Export, previews in {{MODELING}}/3D/Previews | IMPORT |
| IMPORT | tech-art | prefab + materials under {{UNITY}}/Assets/_Project/Art | CODE, QA |
| ANIMATION | animation | clips in {{MODELING}}/Animation, imported under {{UNITY}}/Assets/_Project/Art/Animations | CODE |
| QA | qa | playthrough screenshots in {{SCREENSHOTS}}/ | CTO |

Dependencies exist only where an item needs another item's output (a model needs its reference, an import needs the model,
a screenshot check needs the scene). The code lane uses primitives until the asset lane delivers.

## Asset pipeline
A reference image comes first (front, side, back, 3/4). The model is built from it in headless Blender, exported as FBX,
and rendered as turnaround previews. The import item makes the prefab and takes a screenshot in the scene.
Nothing is modelled without a reference; at most two review rounds per asset.

## Rules for items
- Every item changes the game: code, a scene, an asset, a test. No item produces only a document, plan or report.
  A short README inside the folder an item creates is fine.
- Every item names the GDD acceptance criterion (AC-n) it moves forward and how a human sees the result
  (a test name, a scene to open, an image path).
- Unity batch runs are serialised by the machine lock; planning and authoring are not.
