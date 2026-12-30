# Security Policy

## Privacy & Data Handling
- **Zero source code uploaded:** Vinisa reads your Git diff strictly locally inside your terminal or AI coding agent. When you opt into syncing (`vinisa sync .`, `vinisa save --sync`, or `post-commit`), only redacted Q&A text and `file:lines::symbol` metadata leave your machine.
- **Local-only by default:** `vinisa save` makes zero outbound network calls unless you explicitly opt in with `--sync` or `VINISA_AUTO_SYNC=1`.
- **Automatic redaction:** API keys, Bearer tokens, private keys, connection strings, emails, and custom `.vinisa.json` `redactTerms` are masked before saving or syncing.
- **Git & sync guardrails:** Refs are validated against leading-`-` and disallowed characters (`assertSafeGitRef`), GitHub sync targets can be locked with `allowedSyncRepos`, and remote `SKILL.md` templates never auto-update in the background.

## Reporting a Vulnerability
Please report security issues privately by opening a GitHub Security Advisory at https://github.com/mkgn/vinisa/security/advisories/new rather than posting a public issue.
