# AGENTS.md — Vinisa (විනිස)

<!-- >>> vinisa >>> -->
## Vinisa (විනිස) — Comprehension Check & Chat Commands

When asked to run `vinisa`, `/vinisa`, or any `vinisa <subcommand>` in chat:
- **Help (`vinisa help`):** Show presets (`lite|standard|strict`), diff flags (`--staged|--last|--per-commit`), skill levels (`intern|junior|mid|senior`), and subcommands (`show`, `search`, `report`, `digest`, `analyze`, `sync`, `pr`, `test-adapter`, `doctor`, `check`, `hook`).
- **Subcommands:** Run `npx --yes vinisa-cli <subcommand> ...` directly in the repo and show the output.
- **Comprehension check (100% local):**
  1. Run `npx --yes vinisa-cli scan .` (map `lite|standard|strict` -> `--preset`, `intern|junior|mid|senior` -> `--level`).
  2. If `mode === "per-commit"`, step through `pendingCommits` one commit at a time and save each with `--commit <commitSha>`; otherwise stop if `skippedLowRisk` or `alreadyAnswered` is `true`.
  3. Calibrate up to `policy.recommendedQuestions` questions to `policy.skillLevel` (`intern` = foundational concepts, `junior` = control flow/errors, `mid` = invariants, `senior` = concurrency/architecture) targeting `addedUnits` and `topFiles`.
  4. **Never answer, draft, or suggest answers yourself.** Wait for the human developer's own words.
  5. Save exact answers **locally only** (zero network calls): `npx --yes vinisa-cli save . --mode agent-skill --qa-file <tmp.json> --markdown` (pass `--staged` / `--commit <sha>` / `--level` to match scan; use `"needsReview": true` when unsure). External syncing runs separately via `vinisa sync .` or an optional `post-commit` hook.
<!-- <<< vinisa <<< -->
