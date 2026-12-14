---
name: ci-cd
description: "CI pipeline conventions: required checks (tests, secret scan, dependency audit, license audit), branch protection, artifact retention."
argument-hint: "[new|update|review] [pipeline file]"
user-invocable: true
allowed-tools: Read, Glob, Grep, Write, Edit, Bash(git diff *), Bash(git log *)
model: sonnet
---

# CI/CD

## When to use

- Creating or changing a pipeline under `.github/**` or `tools/ci/**` (devops scope).
- Reviewing why a pipeline check failed or was skipped.
- Release builds: the build itself is a `release` action and needs L2.

## Inputs

- Existing workflow files, the project's engine and test commands, and `config/approval-rules.yaml`.
- Required secrets by name only (they live in Paperclip secrets / the CI secret store).

## Steps

1. Define the required checks that must pass on every pull request and on the default branch:
   1. Build and unit/edit-mode tests (the project's own test command).
   2. `secret-scan`: gitleaks when available, otherwise the built-in pattern scan.
   3. `dep-audit`: `npm audit`, `pip-audit`, or `osv-scanner` as available.
   4. `license-audit` for changed manifests, skills, and assets.
   5. Config validation (`pnpm validate-config`) when `config/**` changes.
2. Make the checks required and blocking. A skipped or disabled check counts as a failure; never mark a failing test as allowed-to-fail to get green.
3. Branch protection (describe in the pipeline doc, apply by a human or the merge gate): the default branch accepts changes only through the merge gate (`pnpm exec tsx src/cli/merge.ts`), no direct pushes by agents, no rewriting of protected history, linear history, required status checks up to date before merge.
4. Pipeline hygiene: pin third-party actions and tools to a full commit hash or exact version; minimal `permissions` (read by default); no secrets exposed to pull requests from forks; secrets referenced by name only; timeouts on every job; cache keys include the lockfile hash.
5. Artifacts: build outputs and test reports kept 14 days for pull requests, 90 days for release builds; coverage and scan reports 30 days. Release artifacts are checksummed and the checksum is recorded in `docs/release/`.
6. Failure policy: a failing required check blocks the merge gate; flaky tests are quarantined by QA with a ticket, not silenced.
7. Document the pipeline in `docs/release/ci.md` and list each required check with its command, owner, and failure action.
8. Any change that weakens a check, removes branch protection, or adds a new dependency/action is L2 (`architecture` or `new-dependency`).

## Output format

```markdown
# CI/CD Pipeline: <project>   Updated: <date>
## Required checks
| Check | Command | Blocking | Owner | On failure |
|---|---|---|---|---|

## Branch protection
<rules, applied by whom, verified on <date>>

## Pipeline hygiene
- Pinned actions/tools: <yes/no, list exceptions>
- Permissions: <read-only default; exceptions>
- Secrets referenced (names only): <list>

## Artifact retention
| Artifact | Retention | Location |
|---|---|---|

## Change log
- <date>: <change> (L<level>)
```

## Hard rules

- Never put secret values in workflow files, logs, echoed variables, or artifacts; reference names only.
- Never disable, skip, or loosen a required check to get a build green.
- Third-party actions and tools are pinned and vetted like skills (`skill-vetting` / `license-audit` rules apply).
- Pipelines must not run unreviewed code from forks or untrusted issues with secrets available.
- The merge gate, not the pipeline or an agent, decides merging.
- Write only under `.github/**`, `tools/ci/**`, `docs/release/**`.
