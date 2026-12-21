# {{NAME}} - Master Brief

> Fill every section. A section that still contains TODO counts as missing and Start is refused.
> Keep it to one page: the GDD holds the details.

## Game
TODO: one paragraph. What the game is, who plays it, what makes it fun.

## Platform & engine
- Engine: Unity {{UNITY_VERSION}}
- Platforms: TODO (e.g. Android + iOS, portrait 1080x1920)
- Input: TODO (touch / mouse / gamepad)

## Scope of this run
TODO: what this run must deliver. Example: "Vertical slice: the first level playable from title screen to result screen, with final art for the player and 3 props."

## Out of scope
- TODO: what must NOT be built now (online, IAP, settings menu, localisation...)

## Definition of done
- `node tools/studio-unity.mjs test` is green
- `node tools/studio-unity.mjs playthrough` wins level 1 and saves at least 6 screenshots to Screenshots/playthrough/
- TODO: anything else a human checks (frame rate, build size...)
