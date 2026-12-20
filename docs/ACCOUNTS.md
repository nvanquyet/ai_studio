# Accounts and API keys

The company registry lives in `config/accounts.yaml`. Each project has its own routing table.

| Mode | What it is | Where it lives |
|---|---|---|
| **Account** (`subscription`) | A login you sign in to once (Claude or Codex/ChatGPT). The CLI saves the session. | Its own folder `ai-studio/data/accounts/<id>` (gitignored). Never the CLI's default folder, so any number of accounts can coexist on one machine. |
| **Antigravity** (`none`) | The signed-in `agy` CLI. | The local CLI manages its own session. |
| **API key** (`api_key`) | A key billed per token. | A Paperclip secret named by `secretRef` (encrypted). Never in files. |

## Manage them (console: Accounts & API keys)
- **+ Add account**: pick provider and mode. For an Account the sign-in window opens at once and the session is saved in the account's own folder. For an API key, paste it on the card (stored encrypted).
- Card buttons: Log in / Switch account, Re-check, Edit, Rename, Delete (disabled while used).
- Choose account, provider model, effort, optional fallback and activation per role. **Save & apply** updates the project copy and Paperclip. Local CTO and review decisions use signed-in CLIs.
- Registry validation rejects an account whose folder is a CLI default folder, and two accounts sharing one folder.

## Limits and usage (console: Usage & budget)
- Per account: tokens in/out, cost (API keys), runs; per project the same. Data comes from Paperclip's cost events.
- **Set limits** stores soft limits on the account (`limits:` monthlyBudgetUsd, monthlyTokens, runsPerDay, maxParallel) and shows progress bars. A subscription's real quota is only known to its provider.

## Model availability

Use **Refresh logins & models** to update the model and effort choices for each login. The [workspace guide](CLIENT-FLOW.md#account-model-lists) explains live checks, cache expiry and API-key accounts.

## Resolution order
project route > department > provider:model > provider > the department's company default (`studio.yaml`).
