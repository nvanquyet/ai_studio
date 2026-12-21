# 007 Flow v2: studio layout, preflight and loop guards

Date: 2026-12-21. Status: accepted (implemented on wip/studio-dispatcher-and-review, not yet run on a real game).

## Context
Runs on a real project spent most of their time on documents and task splitting, looped on the same errors (missing CLI,
signed-out account, invalid plans) without pausing, merged work that review had failed, and built games that did not reach the
GDD. Specific causes found in code: the CTO prompt hard-coded one card game; QA was skipped for any project whose Unity folder was
not `UNITY_PROJECT_BLINDSHIFT`; milestones auto-approved L2; merges always pushed; only quota errors failed over; the run cap reset
on re-issue; the plan had to detail all five phases up front; frozen engine copies were never refreshed.

## Decision
- One game = one ROOT with fixed folders (docs/FLOW-V2.md). The Unity project is created by the editor, never by hand.
- The project config and the frozen engine copy live in `ROOT/.studio`; `ROOT:<id>` is a per-machine workspace root.
- Start is gated by a preflight; the input is checked section by section.
- The CTO plans the current phase only, with no document-only items, and reads the game's own method file.
- Guards: error classes with fail-over, project and card breakers, run budgets, review FAIL parks, no auto L2, no push by default.
- Every step writes a report into `ROOT/Reports`.
- Engine copies carry `ENGINE_VERSION`; a paused copy is refreshed when the version changes.

## Consequences
Existing projects keep working (layout is optional; reports stay in `${DATA}\reports`). The old card-game method is kept in
`config/templates/methods/deck-of-fools.md`; copy it to that game's `design/PRODUCTION_METHOD.md` to keep its behaviour.
