# Client workspace

Open [AI Studio](http://127.0.0.1:3200/studio/). Paperclip runs on loopback port 3100.

New Unity games use **flow v2** (New project > Studio layout): ROOT tree, Unity project made by the editor, MCP, then
**Check** and **Start**. See [FLOW-V2.md](FLOW-V2.md) for the steps, the required Brief/GDD sections, the CTO prompt rules, the
loop guards and `ROOT/Reports`. The steps below apply to every project.

1. Select a project in the header or choose **New project**. Use a distinct ID and name for each project. Choose an appropriate QA command for the engine.
2. In **Brief & references**, supply a Master Prompt and a GDD. Paste text or load Markdown or text files up to 900 KB each. Reference notes and links are optional. Saving while paused queues the input.
3. In **Accounts & models**, select each role's account, model, effort, optional fallback and activation. **Save & apply** updates the next assignment without restarting the console. An in-flight call can finish on its original model. **Refresh logins & models** queries each signed-in CLI. The primary and fallback pickers use each model’s own effort levels. The account card shows the source of the list.
4. Select **Check** to see every blocking problem (paths, git, Unity, input sections, CLI logins, MCP, Paperclip) with its fix; the result is saved in the project's reports (`checks/`). Select **Start** when ready to run agents; Start runs the same check and refuses while a blocking problem remains. The CTO produces the roadmap and a local commit of `production/backlog.json` in the game repository. The dispatcher issues ready work through Paperclip. Changing inputs or sending a message prompts a revised plan. Existing assignments keep their IDs and worktrees.
5. Inspect dependencies, comments, commits, media and test output by choosing a task. **Pause** stops new dispatch and requests a pause for this project's agents. An active CLI or test may finish. Checks run again before merging. Other projects must be paused before starting a new one.

## Sending changes mid-task

Use **Message CTO** from any page. Type a question or updated requirement and select **Send to CTO** or press Ctrl+Enter. A paused project stores messages until Start. In a running project the new request blocks the next merge until the CTO processes it. The CTO responds in the conversation and can change pending work, add follow-ups and redirect open assignments. A worker already running can finish its current call. The dispatcher sends the revised acceptance criteria to that same worker in the original worktree and requires a fresh commit and review. Completed work is preserved.

## Account model lists

Codex uses App Server `model/list` with the account's own `CODEX_HOME`. Claude Code supplies its model picker through a control-only initialization under the account's `CLAUDE_CONFIG_DIR`. Antigravity uses `agy models`. These checks send no inference prompt. The picker reflects what the CLI advertises. Provider-side limits may still reject a call.

Model lists are reused for five minutes. A failed refresh can reuse the last account-specific result for up to 24 hours, marked as cached. The cache contains model identifiers, labels, effort levels and a timestamp. For API keys held in Paperclip, the tool identifies the list as configured and unverified.

## Isolation

The installation supplies the web console, company account registry and templates. Creating a writable project or saving its first brief prepares a standalone runtime at `<PROJECTS>/_flows/<id>/`. The default projects root is the sibling of `ai_studio` named `projects`.

| Location | Contents |
| --- | --- |
| `engine.json`, `packages/`, `node_modules/`, `scripts/`, `agents/`, `skills/` | Frozen dispatcher, dependencies, model drivers and instructions |
| `config/projects/<id>.yaml` | Local project overrides including repository, QA, code rules, L2 and routes |
| `input.json`, `control.json` | Client input, intent history, grants and pause state |
| `runtime.json`, `state.json` | Resolved settings, account references, worktree mappings, reviews and planning progress |
| `<PROJECTS>/_worktrees/<id>/` | Task branches checked out separately from both the game and the installation |

A local project YAML takes precedence over a shipped example. Runtime creation excludes login directories and API secrets. Existing copies keep their engine version after template edits. Running the template dispatcher directly is refused. The game repository holds production output, including the roadmap, and remains separate from the engine.

## Progress and limits

Phase 0 collects input. Phases 1 through 5 each contribute 20% based on merged tasks. Overall progress reaches 100% after CTO acceptance of the last phase. The issued batch counts completed Paperclip issues. Release readiness does not publish the game.

CTO and independent review use signed-in local CLI sessions. Workers can also use Paperclip secrets. A quota error puts that account on a cooldown until its reset; a "down" error (CLI missing, signed out, invalid key) takes it out for 30 minutes. Both move the request to the configured fallback at once when available. The same error repeated 5 times pauses the project itself (the reason is shown and written to `ops/`); the same error 3 times on one card, or a second review FAIL, parks that card until the next Client message. Codex and Antigravity balances are displayed when the local provider exposes a valid measurement. Usage and configured budgets are separate. Unknown provider balances stay unavailable.

The dispatcher checks payment and publication requests before assigning work. Restrict store credentials and payment permissions at the provider as well. An approved task grants only its stated action. Local dirty files, missing branch evidence and merge conflicts prevent automatic integration.

## Existing boards

For an optional offline preparation step with Paperclip running and agents paused, run `node node_modules/tsx/dist/cli.mjs src/cli/prepare-flow.ts <id> [previously-active-agents.json]` from `packages/core`. This reads issues and Git metadata into the paused project copy. The optional JSON list contains objects with agent IDs that were active before maintenance. The next explicit Start can resume those agents as needed. No game files are changed by the import.
