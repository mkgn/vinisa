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
            adaptiveQuestions: {
                base: 2,
                perNewUnits: 2,
                perNewFiles: 3,
                perModifiedFiles: 8,
                perHighRiskFile: 1,
                churnTiers: [200, 600, 1500],
                layerSpreadMax: 3,
                min: 2,
                softMax: 10,
                hardMax: 16,
                megaCommitFiles: 15,
                megaCommitChurn: 800,
            },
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
        maxQuestions: 8,
        adaptiveQuestions: {
            base: 2,
            perNewUnits: 3,
            perNewFiles: 3,
            perModifiedFiles: 8,
            perHighRiskFile: 1,
            churnTiers: [200, 600, 1500],
            layerSpreadMax: 3,
            min: 1,
            softMax: 8,
            hardMax: 14,
            megaCommitFiles: 15,
            megaCommitChurn: 800,
        },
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
description: Vinisa (විනිස) — Zero-key developer comprehension check with tiered questioning, dynamic budgets, and pluggable tech-stack skill packs. Supports "vinisa", "/vinisa help", presets (lite|standard|strict), skill levels (intern|junior|mid|senior), and all CLI subcommands.
---

# Vinisa (විනිස) — Tiered Agent Skill

Activate when the user says \`vinisa\`, \`/vinisa\`, or any \`vinisa <command/option>\` in chat.

## Non-Negotiable Rules

1. **NEVER answer your own questions.** Never pre-fill, draft, or suggest answers for the developer.
2. **\`save\` is strictly local-only by default (zero network calls).** Never skip saving out of concern for outbound sync. Syncing runs separately via \`vinisa sync .\` or an optional \`post-commit\` hook.

## \`vinisa help\` / \`/vinisa help\`

Print this cheat sheet directly in chat without running a scan:
- **Comprehension Check:** \`vinisa\` (default), \`vinisa lite\` (2 fixed Qs), \`vinisa standard\` (adaptive), \`vinisa strict\` (per-commit, no skip)
- **Diff Targets:** \`vinisa --staged\`, \`vinisa --last\`, \`vinisa --commit <sha>\`, \`vinisa --per-commit\`, \`vinisa --force\`
- **Skill Calibration:** \`vinisa intern\`, \`vinisa junior\`, \`vinisa mid\`, \`vinisa senior\` (or \`VINISA_SKILL_LEVEL\` in \`.env\`)
- **Other Commands:** \`show\`, \`search <query>\`, \`report\`, \`digest\`, \`analyze\`, \`link\`, \`sync\`, \`pr\`, \`test-adapter\`, \`doctor\`, \`check\`, \`upgrade\`, \`hook\`

## Chat Subcommand Routing

For any subcommand (e.g. \`/vinisa search "redis"\`, \`vinisa test-adapter\`, \`vinisa link\`):
- Run \`${runner} <subcommand> [args]\` directly and show the output cleanly.
- For \`vinisa search <query>\`, run \`${runner} search "<query>" --json\` and cite exact \`commitSha\`, \`file\`, and \`symbol\`.

## Comprehension Check Workflow (Tiered Execution)

### Phase 0 — Scan & Load Context
1. Run \`${runner} scan .\` (map \`lite|standard|strict\` -> \`--preset\`; map \`intern|junior|mid|senior\` -> \`--level\`; pass \`--staged|--last|--commit|--per-commit|--force\` if requested).
2. Handle skip / per-commit state:
   - If \`mode === "per-commit"\`: if \`pendingCount === 0\`, report verified and stop. Otherwise process \`pendingCommits\` one at a time (\`Commit 1/N\`) and save each with \`--commit <commitSha>\`.
   - Single-diff mode: stop if \`skippedLowRisk\` or \`alreadyAnswered\` is \`true\` (unless \`--force\`).
3. If \`policy.activeStacks\` is non-empty, read each listed stack pack file (remote-cached packs from \`vinisa-hq\` take priority over local \`.vinisa/stacks/*.md\`) and apply its **Layer Map**, **Failure Modes**, **Noise Rules**, and **Skill-Level Lens**.
4. Show \`policy.questionBreakdown\` and \`policy.tier\` briefly when adaptive. If \`warning\` is present (heavy/large commit), surface it concisely.

### Execute According to \`policy.tier\`

- **Tier 1 — \`small\` (1–4 Qs, focused diff):**
  - Single round of direct unit-level questions on \`addedUnits\` and \`topFiles\`.
- **Tier 2 — \`medium\` (5–8 Qs, feature diff):**
  - Single round grouped by layer using \`policy.questionPlan\`:
    - \`architecture\`: cross-file data flow and contracts.
    - \`riskDeepDive\`: high-risk logic, mutations, error handling, invariants.
- **Tier 3 — \`heavy\` (9+ Qs, mega-commit / multi-layer):**
  - Split into clear headings (or 2 conversational rounds to prevent fatigue) using \`policy.questionPlan\`:
    - **Bucket A — Architecture & Boundaries (\`architecture\`):** cross-layer contracts (e.g. UI <-> Service <-> Data/DI).
    - **Bucket B — High-Risk & Core Logic (\`riskDeepDive\`):** mutations, auth, DB transactions, concurrency.
    - **Bucket C — AI Blind-Spot Spot Checks (\`spotCheck\`):** sample across newly added files so generated glue code is verified.

### Calibrate Depth to \`policy.skillLevel\` (Learning-First)
- **\`intern\`:** Foundational purpose, entry points, and *why* a pattern exists (encouraging tone).
- **\`junior\`:** Control flow, null/error handling, basic edge cases.
- **\`mid\`:** Invariants, state transitions, API/service contracts.
- **\`senior\` (or unset):** Concurrency races, security boundaries, failure modes, trade-offs.

**STOP and wait for the human developer's own answers.**

### Save Exact Answers Locally (Zero Network Calls)
- If unsure about AI-generated code, keep the developer's exact words and set \`"needsReview": true\`.
- If \`policy.skipAllowed\` is \`true\` and a question is skipped, set \`"skipped": true\`.
- Attach optional \`file\`, \`lines\`, and \`symbol\` on each Q&A entry; pass \`--level <policy.skillLevel>\` if set.
- Run (never add \`--sync\` in chat unless asked):
  \`\`\`bash
  ${runner} save . --mode agent-skill --qa-file <tmp-qa.json> --markdown
  \`\`\`
- Remind the user they can push synced targets anytime with \`vinisa sync .\` (or \`post-commit\` hook).
`;
}
export function buildCursorRuleMdc(runner = DEFAULT_CLI_RUNNER) {
    return `---
description: Vinisa (විනිස) zero-key PR/diff comprehension check, tiered skill runner, and chat commands
alwaysApply: false
---

# Vinisa Rule

When the user says \`vinisa\`, \`/vinisa\`, or any \`vinisa <subcommand>\`:

1. **Help:** List presets (\`lite|standard|strict\`), diff flags (\`--staged|--last|--per-commit\`), skill levels (\`intern|junior|mid|senior\`), and subcommands (\`show\`, \`search\`, \`report\`, \`digest\`, \`analyze\`, \`link\`, \`sync\`, \`pr\`, \`test-adapter\`, \`doctor\`, \`check\`, \`upgrade\`, \`hook\`).
2. **Direct subcommands:** Run \`${runner} <subcommand> ...\` directly and return the output.
3. **Comprehension check (100% local):**
   - Run \`${runner} scan .\` and read \`.agents/skills/vinisa/SKILL.md\` plus any stack packs in \`policy.activeStacks\`.
   - Follow \`policy.tier\` (\`small|medium|heavy\`) and \`policy.questionPlan\` calibrated to \`policy.skillLevel\`.
   - **NEVER answer, draft, or suggest answers.** Wait for the human's own words.
   - Save locally only: \`${runner} save . --mode agent-skill --qa-file <tmp.json> --markdown\`.
`;
}
export function buildAgentsSnippet(runner = DEFAULT_CLI_RUNNER) {
    return `## Vinisa (විනිස) — Comprehension Check & Chat Commands

When asked to run \`vinisa\`, \`/vinisa\`, or any \`vinisa <subcommand>\` in chat:
- **Non-negotiable rules:** Never answer, draft, or suggest answers yourself. \`save\` is strictly locally only (zero network calls) unless \`--sync\` is requested.
- **Full workflow:** Read \`.agents/skills/vinisa/SKILL.md\` (and any stack pack paths returned in \`policy.activeStacks\`) and follow \`policy.tier\` + \`policy.questionPlan\` from \`${runner} scan .\`.
- **Direct subcommands / help:** Run \`${runner} <subcommand> ...\` directly (\`show\`, \`search\`, \`report\`, \`digest\`, \`analyze\`, \`link\`, \`sync\`, \`pr\`, \`test-adapter\`, \`doctor\`, \`check\`, \`upgrade\`, \`hook\`).
- **Save:** \`${runner} save . --mode agent-skill --qa-file <tmp.json> --markdown\` (pass matching \`--staged\` / \`--commit <sha>\` / \`--level\`; mark unsure answers \`"needsReview": true\`).`;
}
export function buildCopilotInstructionsSnippet(runner = DEFAULT_CLI_RUNNER) {
    return buildAgentsSnippet(runner);
}
