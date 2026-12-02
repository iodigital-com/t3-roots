# Secrets

Keep credentials in 1Password instead of storing raw values in T3 Code, and let agents request one-off secrets in a private card instead of chat history.

> Note: **Settings → Secrets** is in preview and may not appear in every build. In-thread secret request cards from agents work everywhere.

## Connect 1Password

Install and sign in to the [1Password CLI](https://developer.1password.com/docs/cli/) (`op`) on the **T3 Code server machine**. On headless or remote servers, use a [1Password service account](./secrets-1password-service-account.md) or [1Password Connect](./secrets-1password-connect.md) so `op` doesn't wait for desktop approval.

1. Open **Settings → Secrets → Add provider** (configured per environment).
2. Enter a name and the 1Password account shorthand, sign-in address (without `https://`), or ID from `op account list`.

## Use secret references

Credential fields in Settings (provider env vars, source control tokens, usage keys, device host tokens) include a source picker: choose **Value** for a literal value or select your 1Password provider and paste a reference like `op://vault/item/field`.

- Click the check button to verify a reference immediately.
- To use a variable from a 1Password Environment, enter `op-env://environment-id/VARIABLE` with the Environment's ID and the exact variable name. The selected account must have access to that Environment. Variables with the same name in different Environments stay separate. A missing or empty variable is unreadable; T3 Code never uses a value inherited from the server instead.
- Environment references require an `op` version that supports `op run --environment`. When running the standalone T3 Code executable, Node must also be available on the server's `PATH`. The desktop app includes its own runtime.
- T3 Code reads secrets on demand (e.g. when starting a provider). If a secret cannot be read, check the reference and 1Password CLI integration (or unlock 1Password on the server machine), then click **Refresh** in **Settings → Providers**, **Refresh providers** in mobile environment settings, or the **Refresh** button on a thread's provider error. No restart is needed, and T3 Code never replaces a saved credential it cannot read with another login.
- Removing a secret provider clears fields referencing it in T3 Code without touching 1Password.

## When an agent asks for a secret

When an agent calls `request_secret`, T3 Code displays a private card in the thread (web, desktop, and mobile) instead of asking you to paste into chat.

- Enter a value (or pick a 1Password reference if configured and permitted) and click **Save securely**, or **Decline**.
- Values never appear in conversation history. For T3 tools, the secret is passed directly without exposing it to the agent; for shell commands, the card tells you that the value is written to a private temporary file readable by the agent's commands for ~24 hours.
