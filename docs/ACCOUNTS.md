# Accounts and API keys

Exactly two modes. Nothing runs on an account that is not listed in `config/accounts.yaml`.

| Mode | What it is | Where it lives |
|---|---|---|
| **Account** (`subscription`) | A login you sign in to once (Claude, Codex/ChatGPT, Gemini, Hermes). The CLI saves the session. | Its own folder `ai-studio/data/accounts/<id>` (gitignored). Never the CLI's default folder, so any number of accounts can coexist on one machine. |
| **API key** (`api_key`) | A key billed per token. | A Paperclip secret named by `secretRef` (encrypted). Never in files. |

## Manage them (console: Accounts & API keys)
- **+ Add account**: pick provider and mode. For an Account the sign-in window opens at once and the session is saved in the account's own folder. For an API key, paste it on the card (stored encrypted).
- Card buttons: Log in / Switch account, Re-check, Edit, Rename, Delete (disabled while used).
- **Which account does each project use**: per department, per provider or provider+model, per project; **Apply to agents** pushes the choice to the live agents.
- Registry validation rejects an account whose folder is a CLI default folder, and two accounts sharing one folder.

## Limits and usage (console: Usage & budget)
- Per account: tokens in/out, cost (API keys), runs; per project the same. Data comes from Paperclip's cost events.
- **Set limits** stores soft limits on the account (`limits:` monthlyBudgetUsd, monthlyTokens, runsPerDay, maxParallel) and shows progress bars. A subscription's real quota is only known to its provider.

## Resolution order
department > provider:model > provider > the department's company default (`studio.yaml`).
