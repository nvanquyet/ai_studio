# 006 - Independent reviewer on Antigravity (replaces the Gemini CLI)

Status: accepted by the owner (2026-12-16). Verified: the script and the config (tests, `pnpm check`) and two real `agy` reviews; **not verified**: a run inside Paperclip (see the table).

## Why
The Gemini CLI answers a personal Google sign-in with "This client is no longer supported ... migrate to Antigravity". The owner is signed in to Antigravity (`agy`), so the Google-family reviewer runs through it. Claude and Codex departments keep working as before; only the Google provider changed.

## What
- Provider `antigravity` (max 1 at a time, weekly quota: `agy usage`). New field `provider` on a department overrides the adapter's provider; one function `providerOf` in `config.ts` is the only place that decides it.
- Department `cross-review` (`process` adapter, account `antigravity-main`, kind `none`: the login lives in `agy` itself). It runs `packages/core/src/review/agyReview.mjs`.
- `cross-review` is the first reviewer of `design`, `engineering` and `art-2d`, so `pickReviewer` (different provider wins) always sends their work to a different model family. It is in the `lean`, `standard` and `full` profiles.
- The Gemini account card stays, labelled unusable, until someone adds a Gemini API key.

## How the reviewer works (measured on this PC)
- `agy` headless only answers over stdin stream-json, with tools denied: every file to judge is inlined into the prompt. The bundle is capped (140 KB total, 25 KB per file). Anything skipped, shortened or binary is listed in the prompt and in the comment.
- It reads text only. The rubric says an unverified claim is NOT VERIFIED, and that a story needing a screenshot cannot get PASS from this reviewer. **Screenshots and renders are therefore judged by a human or a vision-capable reviewer; this one never closes a visual story.**
- Only an explicit last line `VERDICT: PASS|CONCERNS|FAIL` counts; anything else parses as `unknown` and approves nothing.
- Files come from a `Review files:` list in the issue description; absolute paths, `..`, secret-looking names and binaries are refused (`checkReadable`).

## Calibration (2026-12-16, `gemini-4-hydrogen-high`)
| Sample | Result |
|---|---|
| Implementation ignores a parameter the design requires; claims "all tests pass" with no test output | FAIL: named the ignored parameter and marked the claim NOT VERIFIED |
| Correct implementation + 3 tests + a retained run log | PASS, each criterion quoted; noted the log looked abbreviated |

Limit shown by the second sample: text evidence can be fabricated by the worker. The reviewer's PASS is not a test run. QA still re-runs the suite itself; the merge gate needs both.

## Verification status
| Item | Status |
|---|---|
| Pure functions, config, seed plan, concurrency cap, reviewer choice | unit tests pass (`test/agyReview.test.ts`) |
| `agy` through `agyReview.mjs --local` on a bad and a good sample | observed (above) |
| Paperclip wakes the `cross-review` agent, it finds its issue through `GET /api/companies/:id/issues?assigneeAgentId=...` and comments the verdict | **not run**: the route, its filter and the comment route were read in the Paperclip source, not called |
| Merge gate reading the verdict comment | **not done**: the gate still takes `crossReview` from the Paperclip review stage |

## Consequences
- Quota: one weekly pool for the whole studio's independent reviews; the bundle limit forces small reviews.
- The `process` adapter has no instructions bundle: the role prompt `agents/cross-review/independent-reviewer.md` is documentation for people; the rubric the model sees is `RUBRIC` in the script.
