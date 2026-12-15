# ADR 004: Console, CTO cards, routines

Status: accepted (2026-12-14).

## Decisions
1. **Own console, not a Paperclip plugin.** The plugin route (UI contribution) is unverified on Windows; the console is a small local server using only Paperclip's REST API, so it survives Paperclip upgrades and can also edit our own config (accounts, per-project choices), which Paperclip has no concept of.
2. **Graph = one scene, three cameras** (2D top-down, 2.5D isometric, 3D perspective) on canvas, no third-party library: no supply-chain surface, works offline. Layout is computed in a pure function so the picture is stable between refreshes and testable.
3. **CTO card = Paperclip approval bound to a digest of the exact change.** Older approvals never carry over to edited work; stale pending cards are cancelled. The merge gate, not the console, remains the authority: approving a card does not merge anything.
4. **Routines are created paused.** Each run spends quota; the CTO opts in per routine.
5. **Console writes are guarded**: loopback, Host check, per-run token, same-origin Origin, whole-config validation before write, secrets only for registered `secretRef` names, values never echoed.

## Verification status
| Item | Status |
|---|---|
| Snapshot/graph model, config editor, routines planner, CTO flow, server security | unit/integration tests (fake Paperclip) pass |
| Console against live Paperclip: graph, pending card shown, accounts page | observed (screenshots in docs/evidence) |
| Routines created and re-run idempotently on live Paperclip (demo, paused) | observed |
| Approve / reject / store API key / apply-to-agents through the console against live Paperclip | **not run live** (only against a fake Paperclip in tests); first real use is the CTO's |
| Full L2 merge end to end (worker -> card -> approve -> merge) on a real issue | **not run**: needs a real L2 issue; the card creation and state logic are unit-tested |
| Routine runs by real agents on schedule | not run (routines are paused; dedicated accounts not logged in) |
| `scripts/host-jobs.ps1 -Install` | parsed, not installed (changes Task Scheduler) |

## Known gaps
Notifications (toast/email), Chief of Staff comments on cards, per-account concurrency caps, 3D with real depth sorting of edges (edges are drawn before nodes). (Console sign-in with owner/viewer users was added later, see CONSOLE.md; it still binds to loopback only.)
