---
name: vinisa
description: Vinisa (විනිස) — Zero-key developer comprehension check, decision recall, and reporting directly in AI chat. Supports "vinisa", "/vinisa help", presets (lite|standard|strict), skill levels (intern|junior|mid|senior), and all CLI subcommands.
---

# Vinisa (විනිස) — Agent-Native Skill

Activate when the user says `vinisa`, `/vinisa`, or any `vinisa <command/option>` in chat.

## Non-Negotiable Rules

1. **NEVER answer your own questions.** Never pre-fill, draft, or suggest answers for the developer.
2. **`save` is strictly local-only by default (zero network calls).** Never skip saving out of concern for outbound sync. Syncing happens separately when the user runs `vinisa sync .` or via an optional `post-commit` hook.

## `vinisa help` / `/vinisa help`

If the user types `vinisa help` or `/vinisa help`, print this concise cheat sheet directly in chat without running a scan:
- **Comprehension Check:** `vinisa` (default), `vinisa lite` (2 fixed Qs), `vinisa standard` (adaptive), `vinisa strict` (per-commit, no skip)
- **Diff Targets:** `vinisa --staged`, `vinisa --last`, `vinisa --commit <sha>`, `vinisa --per-commit`, `vinisa --force`
- **Skill Calibration:** `vinisa intern`, `vinisa junior`, `vinisa mid`, `vinisa senior` (or `VINISA_SKILL_LEVEL` in `.env`)
- **Other Commands (runnable in chat):**
  - `vinisa show` — view saved local sessions
  - `vinisa search <query>` — search past Q&A decisions (`--ask`, `--local`, `--repos a,b`)
  - `vinisa report` — export client-ready verification summary (`--since 14d`, `--format md|html`)
  - `vinisa digest` — cross-repo lead digest & `needs-review` triage (`--since 7d`)
  - `vinisa analyze` — batch skill-gap tags, depth (0–3) & training insights (`--since 30d`, `--ask`, `--local`)
  - `vinisa sync` / `vinisa pr` — push pending local sessions or attach walkthrough to GitHub PR
  - `vinisa test-adapter` / `vinisa doctor` / `vinisa check` — verify sync target, env, or CI readiness
  - `vinisa hook install --type pre-commit --mode warn|require` (or `post-commit`) — opt-in Git hooks (bypass: `VINISA_SKIP_HOOK=1`, `VINISA_SKIP_SYNC=1`)

## Chat Subcommand Routing

When the user types a subcommand in chat (with or without `/`, e.g. `/vinisa search "redis"` or `vinisa test-adapter`):
- Run `npx --yes vinisa-cli <subcommand> [args]` directly in the repo and present the output cleanly in chat.
- For `vinisa search <query>`, run `npx --yes vinisa-cli search "<query>" --json` and synthesize a concise answer citing exact `commitSha`, `file`, and `symbol`.

## Comprehension Check Workflow (100% Local)

1. **Scan the repo** (map `lite|standard|strict` -> `--preset <name>`; map `intern|junior|mid|senior` -> `--level <level>`):
   ```bash
   npx --yes vinisa-cli scan .
   ```
   Optional flags: `--staged`, `--last`, `--commit <sha>`, `--per-commit`, `--preset <name>`, `--level <skill>`, `--force`.

2. **Check policy & skip conditions:**
   - **If output has `"mode": "per-commit"`:**
     - If `pendingCount === 0`, tell the user all recent commits are already verified or low-risk and stop.
     - Otherwise step through each entry in `pendingCommits` one at a time (`Commit 1/N`, `2/N`, ...), ask its questions, wait for the human's answers, and save each with `--commit <commitSha>` before moving to the next.
   - **If single-diff mode:**
     - Stop if `skippedLowRisk` or `alreadyAnswered` is `true` (unless `--force`).
   - If `warning` is present (large diff), suggest re-running with `--last`, `--staged`, or `--per-commit`.
   - Ask up to `policy.recommendedQuestions` questions (show `policy.questionBreakdown` when adaptive).

3. **Calibrate questions to `policy.skillLevel` (learning-first):**
   - **`intern`:** Focus on foundational purpose, entry points, and *why* a pattern exists (encouraging tone, starting point to learn).
   - **`junior`:** Focus on control flow, null/error handling, and basic edge cases.
   - **`mid`:** Focus on invariants, state transitions, and API contracts.
   - **`senior` (or unset):** Focus on concurrency races, security boundaries, failure modes, and architectural trade-offs.
   - Target `addedUnits` (new classes, methods, functions) and `topFiles`. Cluster by module boundary on large commits.
   - **Stop and wait for the human's own answers.**

4. **Save exact answers locally (zero network calls):**
   - If the developer honestly says they are unsure about an AI-generated section, keep their words and set `"needsReview": true`.
   - If `policy.skipAllowed` is `true` and they skip a question, set `"skipped": true`.
   - Include optional `file`, `lines`, and `symbol` on each Q&A entry when targeting a specific unit, and pass `--level <policy.skillLevel>` if `policy.skillLevel` is set.
   - Run (local write only — never add `--sync` inside chat unless the user asks):
     ```bash
     npx --yes vinisa-cli save . --mode agent-skill --qa-file <tmp-qa.json> --markdown
     ```
   - After saving, remind the user they can push synced targets anytime with `vinisa sync .` (or automatically via an optional `post-commit` hook).
