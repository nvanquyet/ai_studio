# ADR 003: Explicit account registry, per-project account choice

Status: accepted (2026-12-14). Context: the first version let agents run on whatever login the machine already had. That is wrong for a multi-project company (different projects need different subscriptions or API keys).

## Decision
- All accounts live in `config/accounts.yaml` (kinds: `subscription` with dedicated `home`, `subscription` with `systemLogin: true`, `api_key` with `secretRef`, `none`). No secret values in files.
- Departments name a default `account`. A project overrides it in `accounts:` with precedence: department id > `provider:model` > `provider` > department default.
- Machine-login accounts are refused unless the project sets `allowSystemLogin: true`; `validate-config` prints `MACHINE LOGIN` for them.
- Agents are created per project (`<Dept> / <Role> [<project>]`), so two projects can run different accounts in parallel.
- A dedicated home is passed through the adapter env (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `HERMES_HOME`). Subscription accounts blank `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` so a stray key cannot turn them into metered usage.

## Verified
- `CLAUDE_CONFIG_DIR` pointing at an empty dir reports `loggedIn: false` while the default login is active.
- A live Paperclip agent configured with a logged-out dedicated home stopped at verification with "Authentication failed" (no silent fallback to the machine login).

## Not verified / caveats
- `CODEX_HOME`, `GEMINI_CLI_HOME`, `HERMES_HOME`: documented behaviour only; verify after the first real login of those accounts. Pinned Codex adapter treats a configured `CODEX_HOME` as externally managed (no copy of `~/.codex`).
- Codex adapter falls back to the server process `OPENAI_API_KEY` when the configured value is empty. This machine has none set; keep it that way.
- Concurrency caps (`canStart`) are per provider, not per account.
- API-key accounts need a Paperclip secret created in the UI; none exist yet.
