export const PRESET_NAMES = new Set(["lite", "standard", "strict"]);
export const DEFAULT_CLI_RUNNER = "npx --yes vinisa-cli";
export function getPresetConfig(preset) {
    if (preset === "lite") {
        return {
            scopeMode: "branch",
            maxCommitsPerScan: 10,
            questionMode: "fixed",
            maxQuestions: 2,
            adaptiveQuestions: { base: 2, perNewUnits: 4, perHighRiskFile: 1, min: 1 },
            maxFiles: 3,
            maxChangedFiles: 25,
            maxDiffChars: 16000,
            minChurnToTrigger: 20,
            highRiskPaths: [],
            ignorePaths: [],
            redactTerms: [],
            allowedSyncRepos: [],
            skipAllowed: true,
        };
    }
    if (preset === "strict") {
        return {
            scopeMode: "per-commit",
            maxCommitsPerScan: 15,
            questionMode: "adaptive",
            maxQuestions: 10,
            adaptiveQuestions: { base: 2, perNewUnits: 2, perHighRiskFile: 1, min: 2 },
            maxFiles: 5,
            maxChangedFiles: 40,
            maxDiffChars: 24000,
            minChurnToTrigger: 10,
            highRiskPaths: ["**/auth/**", "**/billing/**", "**/migrations/**"],
            ignorePaths: [],
            redactTerms: [],
            allowedSyncRepos: [],
            skipAllowed: false,
        };
    }
    // standard (default)
    return {
        scopeMode: "branch",
        maxCommitsPerScan: 10,
        questionMode: "adaptive",
        maxQuestions: 6,
        adaptiveQuestions: { base: 2, perNewUnits: 3, perHighRiskFile: 1, min: 1 },
        maxFiles: 3,
        maxChangedFiles: 25,
        maxDiffChars: 16000,
        minChurnToTrigger: 15,
        highRiskPaths: [],
        ignorePaths: [],
        redactTerms: [],
        allowedSyncRepos: [],
        skipAllowed: true,
    };
}
export function buildDefaultSkillMd(runner = DEFAULT_CLI_RUNNER) {
    return `---
name: vinisa
description: Vinisa (විනිස) — Zero-key developer comprehension check, decision recall, and reporting directly in AI chat. Supports "vinisa", "/vinisa help", presets (lite|standard|strict), skill levels (intern|junior|mid|senior), and all CLI subcommands.
---

# Vinisa (විනිස) — Agent-Native Skill

Activate when the user says \`vinisa\`, \`/vinisa\`, or any \`vinisa <command/option>\` in chat.

## Non-Negotiable Rules

1. **NEVER answer your own questions.** Never pre-fill, draft, or suggest answers for the developer.
2. **\`save\` is strictly local-only by default (zero network calls).** Never skip saving out of concern for outbound sync. Syncing happens separately when the user runs \`vinisa sync .\` or via an optional \`post-commit\` hook.

## \`vinisa help\` / \`/vinisa help\`

If the user types \`vinisa help\` or \`/vinisa help\`, print this concise cheat sheet directly in chat without running a scan:
- **Comprehension Check:** \`vinisa\` (default), \`vinisa lite\` (2 fixed Qs), \`vinisa standard\` (adaptive), \`vinisa strict\` (per-commit, no skip)
- **Diff Targets:** \`vinisa --staged\`, \`vinisa --last\`, \`vinisa --commit <sha>\`, \`vinisa --per-commit\`, \`vinisa --force\`
- **Skill Calibration:** \`vinisa intern\`, \`vinisa junior\`, \`vinisa mid\`, \`vinisa senior\` (or \`VINISA_SKILL_LEVEL\` in \`.env\`)
- **Other Commands (runnable in chat):**
  - \`vinisa show\` — view saved local sessions
  - \`vinisa search <query>\` — search past Q&A decisions (\`--ask\`, \`--local\`, \`--repos a,b\`)
  - \`vinisa report\` — export client-ready verification summary (\`--since 14d\`, \`--format md|html\`)
  - \`vinisa digest\` — cross-repo lead digest & \`needs-review\` triage (\`--since 7d\`)
  - \`vinisa analyze\` — batch skill-gap tags, depth (0–3) & training insights (\`--since 30d\`, \`--ask\`, \`--local\`)
  - \`vinisa sync\` / \`vinisa pr\` — push pending local sessions or attach walkthrough to GitHub PR
  - \`vinisa test-adapter\` / \`vinisa doctor\` / \`vinisa check\` — verify sync target, env, or CI readiness
  - \`vinisa hook install --type pre-commit --mode warn|require\` (or \`post-commit\`) — opt-in Git hooks (bypass: \`VINISA_SKIP_HOOK=1\`, \`VINISA_SKIP_SYNC=1\`)

## Chat Subcommand Routing

When the user types a subcommand in chat (with or without \`/\`, e.g. \`/vinisa search "redis"\` or \`vinisa test-adapter\`):
- Run \`${runner} <subcommand> [args]\` directly in the repo and present the output cleanly in chat.
- For \`vinisa search <query>\`, run \`${runner} search "<query>" --json\` and synthesize a concise answer citing exact \`commitSha\`, \`file\`, and \`symbol\`.

## Comprehension Check Workflow (100% Local)

1. **Scan the repo** (map \`lite|standard|strict\` -> \`--preset <name>\`; map \`intern|junior|mid|senior\` -> \`--level <level>\`):
   \`\`\`bash
   ${runner} scan .
   \`\`\`
   Optional flags: \`--staged\`, \`--last\`, \`--commit <sha>\`, \`--per-commit\`, \`--preset <name>\`, \`--level <skill>\`, \`--force\`.

2. **Check policy & skip conditions:**
   - **If output has \`"mode": "per-commit"\`:**
     - If \`pendingCount === 0\`, tell the user all recent commits are already verified or low-risk and stop.
     - Otherwise step through each entry in \`pendingCommits\` one at a time (\`Commit 1/N\`, \`2/N\`, ...), ask its questions, wait for the human's answers, and save each with \`--commit <commitSha>\` before moving to the next.
   - **If single-diff mode:**
     - Stop if \`skippedLowRisk\` or \`alreadyAnswered\` is \`true\` (unless \`--force\`).
   - If \`warning\` is present (large diff), suggest re-running with \`--last\`, \`--staged\`, or \`--per-commit\`.
   - Ask up to \`policy.recommendedQuestions\` questions (show \`policy.questionBreakdown\` when adaptive).

3. **Calibrate questions to \`policy.skillLevel\` (learning-first):**
   - **\`intern\`:** Focus on foundational purpose, entry points, and *why* a pattern exists (encouraging tone, starting point to learn).
   - **\`junior\`:** Focus on control flow, null/error handling, and basic edge cases.
   - **\`mid\`:** Focus on invariants, state transitions, and API contracts.
   - **\`senior\` (or unset):** Focus on concurrency races, security boundaries, failure modes, and architectural trade-offs.
   - Target \`addedUnits\` (new classes, methods, functions) and \`topFiles\`. Cluster by module boundary on large commits.
   - **Stop and wait for the human's own answers.**

4. **Save exact answers locally (zero network calls):**
   - If the developer honestly says they are unsure about an AI-generated section, keep their words and set \`"needsReview": true\`.
   - If \`policy.skipAllowed\` is \`true\` and they skip a question, set \`"skipped": true\`.
   - Include optional \`file\`, \`lines\`, and \`symbol\` on each Q&A entry when targeting a specific unit, and pass \`--level <policy.skillLevel>\` if \`policy.skillLevel\` is set.
   - Run (local write only — never add \`--sync\` inside chat unless the user asks):
     \`\`\`bash
     ${runner} save . --mode agent-skill --qa-file <tmp-qa.json> --markdown
     \`\`\`
   - After saving, remind the user they can push synced targets anytime with \`vinisa sync .\` (or automatically via an optional \`post-commit\` hook).
`;
}
export function buildCursorRuleMdc(runner = DEFAULT_CLI_RUNNER) {
    return `---
description: Vinisa (විනිස) zero-key PR/diff comprehension check, help, and chat commands
alwaysApply: false
---

# Vinisa Rule

When the user says \`vinisa\`, \`/vinisa\`, or any \`vinisa <subcommand>\`:

1. **Help:** If asked for \`vinisa help\` or \`/vinisa help\`, list presets (\`lite\`, \`standard\`, \`strict\`), diff flags (\`--staged\`, \`--last\`, \`--per-commit\`), skill levels (\`intern\`, \`junior\`, \`mid\`, \`senior\`), and subcommands (\`show\`, \`search\`, \`report\`, \`digest\`, \`analyze\`, \`sync\`, \`pr\`, \`test-adapter\`, \`doctor\`, \`check\`, \`hook\`).
2. **Direct subcommands:** For \`search\`, \`report\`, \`digest\`, \`analyze\`, \`show\`, \`sync\`, \`pr\`, \`test-adapter\`, \`doctor\`, \`check\`, or \`hook\`, execute \`${runner} <subcommand> ...\` directly and return the result.
3. **Comprehension check (100% local):**
   - Run \`${runner} scan .\` (mapping \`lite|standard|strict\` to \`--preset\` and \`intern|junior|mid|senior\` to \`--level\`).
   - If \`mode === "per-commit"\`, step through \`pendingCommits\` one by one and save each with \`--commit <commitSha>\`; otherwise stop if \`skippedLowRisk\` or \`alreadyAnswered\` is \`true\`.
   - Calibrate up to \`policy.recommendedQuestions\` questions to \`policy.skillLevel\` targeting \`addedUnits\` and \`topFiles\`. **STOP and wait for the developer's own answers.** Never auto-fill or suggest answers.
   - Save exact answers **locally only** (zero network calls): \`${runner} save . --mode agent-skill --qa-file <tmp.json> --markdown\` (pass \`--staged\` / \`--commit <sha>\` / \`--level\` to match scan; use \`"needsReview": true\` if unsure). Remind the user that \`vinisa sync .\` or \`post-commit\` handles external sync.
`;
}
export function buildAgentsSnippet(runner = DEFAULT_CLI_RUNNER) {
    return `## Vinisa (විනිස) — Comprehension Check & Chat Commands

When asked to run \`vinisa\`, \`/vinisa\`, or any \`vinisa <subcommand>\` in chat:
- **Help (\`vinisa help\`):** Show presets (\`lite|standard|strict\`), diff flags (\`--staged|--last|--per-commit\`), skill levels (\`intern|junior|mid|senior\`), and subcommands (\`show\`, \`search\`, \`report\`, \`digest\`, \`analyze\`, \`sync\`, \`pr\`, \`test-adapter\`, \`doctor\`, \`check\`, \`hook\`).
- **Subcommands:** Run \`${runner} <subcommand> ...\` directly in the repo and show the output.
- **Comprehension check (100% local):**
  1. Run \`${runner} scan .\` (map \`lite|standard|strict\` -> \`--preset\`, \`intern|junior|mid|senior\` -> \`--level\`).
  2. If \`mode === "per-commit"\`, step through \`pendingCommits\` one commit at a time and save each with \`--commit <commitSha>\`; otherwise stop if \`skippedLowRisk\` or \`alreadyAnswered\` is \`true\`.
  3. Calibrate up to \`policy.recommendedQuestions\` questions to \`policy.skillLevel\` (\`intern\` = foundational concepts, \`junior\` = control flow/errors, \`mid\` = invariants, \`senior\` = concurrency/architecture) targeting \`addedUnits\` and \`topFiles\`.
  4. **Never answer, draft, or suggest answers yourself.** Wait for the human developer's own words.
  5. Save exact answers **locally only** (zero network calls): \`${runner} save . --mode agent-skill --qa-file <tmp.json> --markdown\` (pass \`--staged\` / \`--commit <sha>\` / \`--level\` to match scan; use \`"needsReview": true\` when unsure). External syncing runs separately via \`vinisa sync .\` or an optional \`post-commit\` hook.`;
}
export function buildCopilotInstructionsSnippet(runner = DEFAULT_CLI_RUNNER) {
    return buildAgentsSnippet(runner);
}
