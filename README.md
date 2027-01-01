<p align="center">
  <img src="https://raw.githubusercontent.com/mkgn/vinisa/main/vinisa-logo.png" alt="Vinisa logo" width="120" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/vinisa-cli"><img src="https://img.shields.io/npm/v/vinisa-cli?label=npm&color=0d9488" alt="npm version" /></a>
  <a href="https://github.com/mkgn/vinisa/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero runtime dependencies" />
</p>

# Vinisa (විනිස)

> **Prove you read the diff before you ask for a review.**

**Vinisa** (*vi-ni-sa* / *විනිස* — Sinhala for *judgment / discernment*) is a zero-key, zero-dependency CLI and Agent Skill that inspects your highest-risk Git changes, asks 2–6 sharp questions inside the AI coding agent you already use (Cursor, Claude Code, GitHub Copilot, Antigravity, Codex), and attaches a human-authored `Author Walkthrough` to your PR.

- **Zero extra API keys** — runs inside your active AI chat session (optional Ollama/BYOK for `search` and `analyze`).
- **Zero source code uploaded** — diffs stay on your laptop; `save` is local-only by default.
- **Zero runtime dependencies** — plain TypeScript on Node.js 20+, MIT licensed.

---

## What It Looks Like (15-Second Example)

You finish a feature in Cursor, Claude Code, or Copilot and type **`vinisa`**. Vinisa skips trivial edits, targets the high-risk code units in your diff, and asks calibrated questions directly inside your AI chat:

<p align="center">
  <img src="https://raw.githubusercontent.com/mkgn/vinisa/main/docs/assets/vinisa-chat-walkthrough.jpg" alt="Vinisa in-chat comprehension walkthrough" width="760" />
</p>

You answer in your own words — then `npx vinisa-cli pr` posts this on your PR:

```markdown
### Author Walkthrough
- **Scope:** `feat/token-refresh`@`a8f31c2` (`src/auth/refresh.ts`) · Risk: **high** · Mode: `agent-skill`
- **Q:** `src/auth/refresh.ts:42-61::rotateToken` — What prevents two concurrent refresh requests from reusing the same token?
  **A:** It checks the Redis revocation key with `NX` before signing; a duplicate request hits 401 and forces re-login.
- **Q:** `src/auth/refresh.ts:68-74::handleTimeout` — What happens if Redis times out during refresh? **[Needs Review]**
  **A:** Not sure if the client falls back to cached claims or fails closed — needs a quick check before merge.

<!-- vinisa:v1 {"version":1,"risk":"high","commitSha":"a8f31c2","questions":2,"skipped":0,"needsReview":1} -->
```

---

## 30-Second Quickstart

```bash
# 1. Zero-write preview on your last commit (creates no files)
npx vinisa-cli scan . --last

# 2. Initialize .vinisa.json + IDE skills (Cursor, Antigravity, Agents; add --all for Copilot)
npx vinisa-cli init . --preset standard --all

# 3. Open your AI chat and type:
#    vinisa
#    (answer in your own words — Vinisa never answers for you)

# 4. Attach your walkthrough to the open GitHub PR (optional)
npx vinisa-cli pr .
```

*(Prefer a global install? Run `npm install -g vinisa-cli` and replace `npx vinisa-cli` with `vinisa`.)*

---

## Why Vinisa Exists

Before AI coding tools, shipping a feature forced you to learn. You searched Stack Overflow, read three wrong answers, tried a fix, broke it, and walked away understanding how the system actually worked.

AI removed that friction — and quietly took the learning loop with it. Today, anyone can describe an idea and watch working code appear in seconds. That speed is real, but it creates a quiet risk: the bigger the codebase grows, the harder maintenance, debugging, and future changes become when nobody on the team truly knows what the AI wrote.

**Vinisa brings the learning loop back — without slowing you down.**

Instead of banning AI or flooding PRs with more bot comments, Vinisa gives you a gentle 30-second nudge right after the code is written:

- **For solo developers:** It spots the parts of your diff you glossed over and turns them into bite-sized questions calibrated to your level (`intern` to `senior`) — so every commit teaches you something you'll actually need six months from now.
- **For teams and engineering leads:** Saying *"I'm not sure"* (`[Needs Review]`) stops being something developers hide. Across sprints, those honest gaps show you exactly which topics (auth, concurrency, SQL migrations, architecture) deserve a short workshop — turning responsible AI use into real team growth.

Use AI to ship faster. Use Vinisa to make sure **you** still own what you ship.

---

## Built for Developers, Not Surveillance

- **Zero source code leaves your machine:** Only redacted Q&A text and `file:lines::symbol` pointers leave your laptop — and only if you explicitly sync.
- **Local-only by default:** `vinisa save` makes zero network calls unless you pass `--sync` or set `VINISA_AUTO_SYNC=1`.
- **No leaderboards, no grades, no commit traps:** `digest` and `analyze` aggregate by project and technical topic — never by individual developer. Hooks are opt-in, default to non-blocking `warn`, and support instant `VINISA_SKIP_HOOK=1`.
- **Silent on trivial edits:** Automatically skips docs, formatting, tests (discounted), and low-churn diffs.
- **`[Needs Review]` rewards honesty:** Saying *"I'm not sure about this AI-generated block"* beats shipping silent production bugs.

## Not Another AI Code Reviewer

| | AI Reviewers (CodeRabbit / Bugbot) | Static PR Templates | **Vinisa** |
| :--- | :--- | :--- | :--- |
| **What it proves** | A bot scanned the diff | Someone ticked checkboxes | **The author understands the high-risk diff** |
| **Extra API keys** | Paid SaaS seat | None | **None (uses your existing IDE agent)** |
| **Code uploaded** | Full diff sent to 3rd party | None | **None (local-only by default)** |
| **Trivial edits** | Often comments everywhere | Still requires filling out | **Auto-skipped** |

*CodeRabbit reviews the code. Vinisa proves the author understands it.*

---

## Contents

- [Initialize a Project (`init`)](#initialize-a-project-init)
- [Using Vinisa: AI Chat vs. Terminal](#using-vinisa-ai-chat-vs-terminal)
- [Command Reference](#command-reference)
  - [Comprehension Checks (`scan`, `save`, `check`)](#comprehension-checks-scan-save-check)
  - [Git Hooks (`hook`)](#git-hooks-hook)
  - [Decision Recall, Reports, Digest & Skill-Gap Analysis (`search`, `report`, `digest`, `analyze`)](#decision-recall-reports-digest--skill-gap-analysis-search-report-digest-analyze)
  - [PRs, Inspection & CI (`pr`, `show`, `doctor`, `ci-check`)](#prs-inspection--ci-pr-show-doctor-ci-check)
- [Storing & Syncing Q&A Data (Local & External Adapters)](#storing--syncing-qa-data-local--external-adapters)
- [Configuration (`.vinisa.json` & `.env`)](#configuration-vinisajson--env)
- [FAQ & Troubleshooting](#faq--troubleshooting)

---

## Initialize a Project (`init`)

Each repository needs a one-time `init` to create `.vinisa.json` and IDE agent files:

```bash
# Default repo setup (lite | standard | strict)
npx vinisa-cli init . --preset standard

# Multi-IDE teams (adds .github/copilot-instructions.md for VS Code & Visual Studio Copilot)
npx vinisa-cli init . --preset standard --all

# Pull manager-hosted .vinisa.json + custom SKILL.md
npx vinisa-cli init . --from https://raw.githubusercontent.com/my-org/vinisa-config/main --all

# Upgrade an existing project (migrates .vinisa.json, refreshes skills, updates hooks in place)
npx vinisa-cli upgrade .
```

All generated files use `<!-- >>> vinisa >>> -->` markers so existing Copilot/agent instructions are preserved. Commit them so teammates get Vinisa automatically in whichever IDE they open, and add `[projectname].json` and `.env` to `.gitignore`.

> **Tip — Using `/vinisa` in uninitialized repos:** Copy [SKILL.md](https://github.com/mkgn/vinisa/blob/main/SKILL.md) into your global skills folder (e.g. `~/.agents/skills/vinisa/SKILL.md` or `~/.claude/skills/vinisa/SKILL.md`).

---

## Using Vinisa: AI Chat vs. Terminal

- **In AI Chat (Cursor, Claude Code, GitHub Copilot, Antigravity, Codex):**
  - `vinisa help` (or `/vinisa help`) — prints the full cheat sheet in chat.
  - `vinisa`, `vinisa lite`, `vinisa strict`, `vinisa --per-commit`, `vinisa --staged`, `vinisa --last`
  - `vinisa intern`, `vinisa junior`, `vinisa mid`, `vinisa senior` — calibrates question depth.
  - Any CLI subcommand directly in chat (e.g. `vinisa search "redis"`, `vinisa analyze --since 30d`, `vinisa test-adapter`).
- **In Terminal:** Run `npx vinisa-cli <command> [project-path]` (or `vinisa <command>` if installed globally).

---

## Command Reference

### Comprehension Checks (`scan`, `save`, `check`)
```bash
vinisa scan [path] [--per-commit | --staged | --last | --commit <sha>] [--preset lite|standard|strict] [--level intern|junior|mid|senior] [--force]
vinisa save [path] --qa-file answers.json [--mode agent-skill] [--level <skill>] [--sync | --no-sync] [--markdown]
vinisa check [path] [--staged | --per-commit] [--mode warn|require]
```
- **`save` is strictly local-only by default (zero network calls).** Pass `--sync` (or set `VINISA_AUTO_SYNC=1`) to push immediately; otherwise push later with `vinisa sync .` or via an optional `post-commit` hook.
- Unknown CLI flags fail loudly (exit code `2`) so stale versions never silently ignore options.
- `per-commit` walks unverified commits oldest-first, skipping low-risk and `diffHash`-cached commits.
- `skillLevel` calibrates questions from foundational (`intern`) to concurrency/architecture (`senior`).

### Git Hooks (`hook`)
Optional, **non-interactive** checks (`pre-commit` / `pre-push`) and **auto-sync** (`post-commit`). Supports Git worktrees and `core.hooksPath` (e.g. Husky). Default mode is **`warn`**:
```bash
# Warn on unverified staged changes without blocking commits (default --mode warn)
npx vinisa-cli hook install . --type pre-commit --mode warn

# Strictly block commits until a local receipt exists
npx vinisa-cli hook install . --type pre-commit --mode require

# Auto-sync saved local receipts after commit (great for Copilot users)
npx vinisa-cli hook install . --type post-commit

# Instant 0ms env bypasses (without editing hooks)
VINISA_SKIP_HOOK=1 git commit -m "hotfix"
VINISA_SKIP_SYNC=1 git commit -m "offline commit"

# Remove anytime
npx vinisa-cli hook uninstall . --type pre-commit
npx vinisa-cli hook uninstall . --type post-commit
```

### Decision Recall, Reports, Digest & Skill-Gap Analysis (`search`, `report`, `digest`, `analyze`)
```bash
vinisa search "<query>" [--dir <path> | --jsonl <path> | --repos a,b] [--ask] [--local] [--json]
vinisa report [path] [--since 14d] [--format md|html|json] [--output sprint-report.html]
vinisa digest [dir] [--since 7d] [--repos a,b] [--format markdown|slack|json] [--slack-webhook <url>]
vinisa analyze [dir] [--since 30d] [--repos a,b | --jsonl <path>] [--project <name>] [--ask | --local] [--format markdown|json] [--output gaps.md]
```
- `search`: zero-key weighted retriever (Agent-Native RAG in chat), with optional `--ask` / `--local` LLM synthesis.
- `report`: client-ready Human Verification export with automatic secret/`redactTerms` scrubbing.
- `digest`: cross-repo lead triage feed grouped by project and `needs-review` (never a developer leaderboard).
- `analyze`: batch skill-gap analyzer aggregated strictly by project and topic (never by developer). Scores comprehension depth (`0–3`), assigns standardized gap tags (`security-auth`, `concurrency`, `sql-migrations`, `design-patterns`, `architecture-boundaries`, etc.), builds a team heat map, and suggests training sessions. Runs zero-key heuristics by default or refines batches via Ollama/BYOK with `--local` / `--ask`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mkgn/vinisa/main/docs/assets/vinisa-analyze-summary.jpg" alt="Vinisa analysis summary and focus areas" width="760" />
</p>

<details>
<summary><strong>See full Skill-Gap Heat Map &amp; Suggested Training Sessions output</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/mkgn/vinisa/main/docs/assets/vinisa-analyze-heatmap.jpg" alt="Vinisa team skill heat map" width="760" />
</p>
<p align="center">
  <img src="https://raw.githubusercontent.com/mkgn/vinisa/main/docs/assets/vinisa-analyze-training.jpg" alt="Vinisa project breakdown and suggested training sessions" width="760" />
</p>
</details>

### PRs, Inspection & CI (`pr`, `show`, `doctor`, `ci-check`)
```bash
vinisa pr [path] [--dry-run] [--any]          # Attach/update Author Walkthrough in GitHub PR via gh
vinisa show [path] [--json | --markdown]      # View saved local sessions
vinisa doctor [path]                          # Check Git repo, version, gh CLI, PAT, optional LLMs
vinisa ci-check [path] [--mode warn|require]  # PR CI check for <!-- vinisa:v1 -->
```

To add a non-blocking PR check to any external repository, create `.github/workflows/vinisa-check.yml`:
```yaml
name: Vinisa PR Walkthrough Check
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npx --yes vinisa-cli ci-check . --mode warn
```

---

## Storing & Syncing Q&A Data (Local & External Adapters)

Vinisa uses an **offline-first outbox** model: every `save` writes locally to `[projectname].json` first so answers are never lost, then optionally pushes to one or more named targets under `syncTargets` in `.vinisa.json`:

```bash
vinisa test-adapter [path]   # Verifies every configured target without writing dummy rows
vinisa sync [path]           # Retries only targets that have not synced yet (no duplicates)
```

| Adapter (`type`) | What It Does | Key Settings & Env Vars |
| :--- | :--- | :--- |
| **`github-issue`** | Creates/upserts labeled GitHub Issues (`vinisa`, `risk:<level>`, `needs-review`) | `repo` (optional, auto-detected from `origin`), `labels`, `minRiskToSync`; `GITHUB_TOKEN` in `.env` |
| **`http`** | Posts session JSON to any webhook, Cloudflare Worker, or Google Sheet | `endpoint` or `VINISA_SYNC_URL` / `VINISA_SYNC_URL_<ID>` in `.env`, optional `tokenEnv`; set **`"payloadFormat": "flat"`** + optional **`"tabName"`** for spreadsheets |
| **`jsonl`** | Appends 1 JSON line per session (or per Q&A row when `"payloadFormat": "flat"`) | `jsonlPath`, optional `tabName` |

- **Google Sheets (zero OAuth, multi-tab):** See [adapters/google-sheets/README.md](https://github.com/mkgn/vinisa/blob/main/adapters/google-sheets/README.md) and [Code.gs](https://github.com/mkgn/vinisa/blob/main/adapters/google-sheets/Code.gs).
- **Self-hosted Cloudflare Workers + D1:** See [server/README.md](https://github.com/mkgn/vinisa/blob/main/server/README.md).

---

## Configuration (`.vinisa.json` & `.env`)

All fields in `.vinisa.json` are optional:
```json
{
  "extends": "https://vinisa.company.com/api/v1/policy",
  "project": "acme-web",
  "baseBranch": "main",
  "scopeMode": "branch",
  "maxCommitsPerScan": 10,
  "skillLevel": "mid",
  "questionMode": "adaptive",
  "maxQuestions": 6,
  "adaptiveQuestions": { "base": 2, "perNewUnits": 3, "perHighRiskFile": 1, "min": 1 },
  "minChurnToTrigger": 15,
  "highRiskPaths": ["**/auth/**", "**/billing/**", "**/migrations/**"],
  "ignorePaths": ["**/generated/**"],
  "redactTerms": ["ClientCodename", "internal.example"],
  "allowedSyncRepos": ["my-org/vinisa-logs"],
  "skipAllowed": true,
  "syncTargets": {
    "sheets": {
      "type": "http",
      "payloadFormat": "flat",
      "tabName": "acme-web",
      "timeoutMs": 8000
    }
  }
}
```
- **Org Policy Enforcement:** Remote `extends` policies are cached via `git rev-parse --git-path vinisa-policy-cache.json` (offline fallback) and may define `"lockedKeys": ["skipAllowed", "highRiskPaths"]`.
- **Per-Developer `.env` (gitignored):** Set `VINISA_SKILL_LEVEL=intern|junior|mid|senior`, `VINISA_SYNC_URL=...`, `VINISA_SYNC_TOKEN=...`, or `GITHUB_TOKEN=...` locally without editing `.vinisa.json`. Precedence for `skillLevel`: `--level` > `VINISA_SKILL_LEVEL` > `.vinisa.json`.

---

## FAQ & Troubleshooting

### How do I add Vinisa to another repository?
Run `npx vinisa-cli init ./other-repo --preset standard --all` (adds Copilot instructions too), add a gitignored `.env` if syncing externally, and run `npx vinisa-cli test-adapter ./other-repo`.

### Do I need a separate Google Sheet for every project?
No. Point `VINISA_SYNC_URL` in each repo's `.env` to the same Apps Script Web App URL. [Code.gs](https://github.com/mkgn/vinisa/blob/main/adapters/google-sheets/Code.gs) routes rows into a separate tab per `tabName` / `project`.

### How can teammates on the same repo use different `skillLevel` settings?
Set `VINISA_SKILL_LEVEL` in each developer's gitignored `.env` file, or type `vinisa intern` / `vinisa senior` in chat.

### Does Vinisa block `git commit` or rewrite Git history?
Only if you explicitly install a [Git hook](#git-hooks-hook) with `--mode require`. Even then, hooks are non-interactive, never rewrite commit SHAs, and can be bypassed once with `VINISA_SKIP_HOOK=1`.

<details>
<summary><strong>Windows (`nvm4w`) & Visual Studio MinGit Troubleshooting</strong></summary>

- **Visual Studio commit fails with `/bin/bash: .../npx: No such file or directory`:** Hooks installed before `v0.4.2` invoked the POSIX `npx` shim, which Visual Studio's bundled MinGit fails to run under `nvm4w`. Re-run `npx vinisa-cli hook install . --type pre-commit --mode warn` (and `--type post-commit` if installed) to update the hook to probe `npx.cmd`.
- **Broken global junction on `nvm4w`:** If an older global install left a broken junction pointing to a deleted cache folder, run `npm uninstall -g vinisa-cli` first.
- **Stale `_npx` cache:** Run `npx vinisa-cli --version` or `npx vinisa-cli doctor`. If `doctor` prints a `_npx` cache warning, delete the old folder under `%LOCALAPPDATA%\npm-cache\_npx` (Windows) or `~/.npm/_npx` (macOS/Linux).
</details>

## License

[MIT](https://github.com/mkgn/vinisa/blob/main/LICENSE)
