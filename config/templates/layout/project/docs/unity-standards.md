# Unity standards - {{NAME}}

Every rule marked MUST is checked by the independent reviewer (see design/REVIEW_RUBRIC.md).

## Code
- MUST: code lives in `Assets/_Project/Scripts/Runtime` (namespace `{{NAMESPACE}}`) and compiles into `{{NAMESPACE}}.Runtime`.
- MUST: game rules are plain C# classes that can be tested without a scene; MonoBehaviours are thin adapters.
- MUST: gameplay numbers come from `Assets/_Project/Data` (ScriptableObject or JSON), never literals.
- MUST: every rule change has an EditMode test in `Assets/_Project/Tests/EditMode`.
- MUST: no `Find*` calls or allocations per frame in Update loops; cache references.
- SHOULD: one class per file, file name = class name; `[SerializeField] private` over public fields.

## Scenes and prefabs
- MUST: every scene the game uses is in Build Settings (the playthrough walks them in order).
- MUST: the Main scene has a camera tagged MainCamera (screenshots use it).
- SHOULD: prefabs for anything placed more than once.

## Assets
- MUST: imported models are FBX from {{MODELING}}/3D/Export with materials under Art/Materials.
- MUST: textures power-of-two where the platform needs it; sprites in atlases per screen.
- MUST: no asset outside `Assets/_Project/` except packages.

## Verification
- `{{TEST}}` runs the EditMode tests in batch mode.
- `{{PLAYTHROUGH}}` opens every Build Settings scene, runs the scripted playthrough if the game provides one
  (`{{NAMESPACE}}.Editor.Playthrough.Run`), and saves screenshots to ROOT/{{SCREENSHOTS}}/playthrough/.
