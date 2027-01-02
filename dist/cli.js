#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildSkillGapReport, formatSkillGapMarkdown, refineItemsWithLlm, } from "./analyze.js";
import { evaluateCiCheck, readPrBodyFromGitHubEvent } from "./ci.js";
import { CONFIG_FILE_NAME, isAllowedRemoteUrl, loadRepoConfigWithExtends, resolveEffectiveSkillLevel, resolveEffectiveSyncTargets, VALID_SKILL_LEVELS, } from "./config.js";
import { buildDigestSummary, fetchGitHubDigestRecords, formatDigestMarkdown, formatDigestSlackPayload, loadJsonlDigestRecords, loadLocalDigestRecords, parseSinceToDate, } from "./digest.js";
import { loadLocalEnv } from "./env.js";
import { detectLlmProvider, synthesizeSearchAnswer } from "./llm.js";
import { fetchGitHubSearchables, formatSearchHits, loadJsonlSearchables, loadLocalSearchables, searchQaItems, } from "./search.js";
import { getGitRoot, getProjectName, scanRepository, scanRepositoryPerCommit } from "./git.js";
import { installHook, uninstallHook } from "./hook.js";
import { initRepository, upgradeRepository } from "./init.js";
import { CURRENT_SCHEMA_VERSION } from "./config.js";
import { DEFAULT_CLI_RUNNER, PRESET_NAMES } from "./presets.js";
import { evaluateAnswerQuality } from "./quality.js";
import { redactSecrets } from "./redact.js";
import { buildDeliveryReport, fetchGitHubReportSessions, formatDeliveryReportHtml, formatDeliveryReportMarkdown, loadJsonlReportSessions, loadLocalReportSessions, } from "./report.js";
import { appendSession, findSessionByDiffHash, formatWalkthroughMarkdown, getLogFilePath, loadProjectLog, mergeWalkthroughIntoBody, updateSessionTargetResult, } from "./storage.js";
import { syncSessionTargets, testSyncTargets } from "./sync.js";
const VALID_MODES = new Set(["agent-skill", "local-llm", "byok", "manual"]);
function getCliVersion() {
    try {
        const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        return pkg.version ?? "unknown";
    }
    catch {
        return "unknown";
    }
}
function printHelp() {
    const help = `
vinisa (විනිස) v${getCliVersion()} — Zero-key Git diff Q&A & PR Walkthrough CLI

Usage:
  vinisa init [project-path] [options]       Set up .vinisa.json + multi-IDE agent skills in 10s
  vinisa link --server <url> --project <id>  Link repo to vinisa-hq control plane (supports --mock)
  vinisa update-skills [project-path]        Refresh agent skill/rule files (optional --from <url>)
  vinisa upgrade [project-path]              Migrate .vinisa.json, refresh skills & update hooks
  vinisa scan [project-path] [options]       Scan Git diff & output risk-scored JSON
  vinisa save [project-path] [options]       Save human Q&A locally to [projectname].json (no network)
  vinisa sync [project-path] [options]       Push unsynced local sessions to configured syncTargets
  vinisa check [project-path] [options]      Non-interactive gate (warn or require receipt)
  vinisa ci-check [project-path] [options]   PR CI check (reads GITHUB_EVENT_PATH or --pr-body)
  vinisa pr [project-path] [options]         Attach/update Author Walkthrough on GitHub PR via gh
  vinisa show [project-path] [options]       View saved Q&A sessions for a project
  vinisa search <query> [options]            Search past Q&A decisions (for human or AI RAG recall)
  vinisa report [dir] [options]              Export client-ready Human Verification report (md/html/json)
  vinisa digest [dir] [options]              Cross-repo lead digest & needs-review triage feed
  vinisa analyze [dir] [options]             Batch skill-gap tags, depth (0-3) & training insights
  vinisa hook <install|uninstall> [path]     Manage opt-in non-interactive Git hook
  vinisa test-adapter [project-path]         Verify configured sync adapter connectivity/auth
  vinisa doctor [project-path]               Check Git repo, version, gh CLI, and optional LLMs
  vinisa [project-path]                      Shorthand for "vinisa scan [project-path]"

Init / Update-Skills Options:
  --preset <name>       lite | standard (default) | strict
  --from <url>          Fetch remote .vinisa.json (+ optional SKILL.md) from HTTPS base/JSON URL
  --runner <cmd>        CLI command written into skills (default: "${DEFAULT_CLI_RUNNER}")
  --stacks <list>       Comma-separated stack packs (dotnet-razor,react-next,node-api,sql-migrations,auto)
  --inline-stacks       Inject stack pack rubrics directly into SKILL.md via markers
  --all                 Also wire .github/copilot-instructions.md even if .github/ does not exist
  --force               Overwrite existing .vinisa.json

Link Options (vinisa-hq):
  --server <url>        vinisa-hq server URL (https:// or http://localhost for local dev)
  --project <id>        Project ID in vinisa-hq
  --mock                Write remote policy link locally without live handshake (default while HQ API is in progress)

Sync Options:
  --since <window>      Only sync unsynced sessions newer than window (e.g. 7d, 30d)
  --all                 Sync all unsynced local sessions (default when --since omitted)

Scan / Diff Options:
  --preset <name>       Temporary preset override for this scan (lite | standard | strict)
  --level <skill>       Developer skill level: intern | junior | mid | senior
  --per-commit          Scan unverified non-trivial commits individually (overrides scopeMode)
  --staged              Inspect staged diff (git diff --cached)
  --last                Inspect last commit (HEAD~1..HEAD)
  --commit <sha>        Inspect a specific commit
  --base <branch>       Base branch for branch diff (overrides .vinisa.json)
  --max-files <n>       Max high-risk files to include in diffPreview
  --force               Ignore cached diffHash match / skipAllowed policy

Save Options (local-only by default):
  --qa-file <path>      JSON file containing [{ "question": "...", "answer": "..." }]
  --answers-json <str>  Inline JSON array of Q&A pairs
  --stdin               Read JSON array of Q&A pairs from stdin
  --mode <mode>         agent-skill (default) | local-llm | byok | manual
  --model <name>        Optional model identifier (e.g. claude-sonnet, qwen2.5:14b)
  --out <dir>           Directory to store [projectname].json (default: current dir)
  --sync                Opt-in: also push to syncTargets right after saving (or VINISA_AUTO_SYNC=1)
  --no-sync             Explicitly force local-only save (default behavior)
  --markdown            Print formatted PR Author Walkthrough Markdown after saving

Check / PR / CI Options:
  --mode <warn|require> Check mode: warn (exits 0) | require (exits 1 if missing)
  --out <dir>           Directory containing [projectname].json (default: current dir)
  --any                 Use latest saved session even if diffHash differs
  --dry-run             Print formatted PR Walkthrough without calling gh
  --pr-body <text>      Explicit PR body text for ci-check
  --pr-body-file <path> Read PR body from file for ci-check

Hook Options:
  --type <hook>         pre-commit (default) | pre-push | post-commit (auto-sync after commit)
  --mode <warn|require> For pre-commit/pre-push: warn (default, non-blocking) | require
  --runner <cmd>        Custom CLI runner written into hook scripts

Search / Report / Digest / Analyze Options:
  --since <window>      Time window (e.g. 7d, 14d, 30d, 24h, or YYYY-MM-DD)
  --dir <path>          Directory containing local [project].json logs
  --jsonl <path>        Read from a JSONL log file (nested or flat format)
  --repos <a,b>         Fetch from GitHub Issues across owner/repo list
  --project <name>      Filter results to one project name
  --ask / --local       Enable LLM synthesis/refinement (--local = Ollama/LM Studio only)
  --limit <n>           Max search hits (default: 8)
  --format <fmt>        markdown | html | slack | json (varies by command)
  --output <file>       Write report/analysis output to a file
  --title <text>        Custom report title
  --slack-webhook <url> Optional Slack incoming webhook URL for digest

Save/Scan Extra:
  --level <skill>       Developer skill calibration: intern | junior | mid | senior

Env Escape Hatches:
  VINISA_SKIP_HOOK=1    Bypass Vinisa hooks without disabling other repo hooks
  VINISA_SKIP_SYNC=1    Skip post-commit sync and "vinisa sync" (alias: VINISA_NO_SYNC=1)

General:
  -v, --version         Show version and exit
  -h, --help            Show this help message
`.trim();
    console.log(help);
}
function readStdin() {
    return fs.readFileSync(0, "utf8");
}
function parseQaPairs(raw, skipAllowed, redactTerms = [], force = false) {
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (err) {
        throw new Error(`Invalid Q&A JSON: ${err.message}`);
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error("Q&A input must be a non-empty JSON array of { question, answer } objects.");
    }
    const pairs = [];
    const warnings = [];
    for (let i = 0; i < parsed.length; i += 1) {
        const item = parsed[i];
        if (!item || typeof item !== "object") {
            throw new Error(`Q&A item at index ${i} must be an object.`);
        }
        const question = typeof item.question === "string" ? item.question.trim() : "";
        const answer = typeof item.answer === "string" ? item.answer.trim() : "";
        const skipped = item.skipped === true;
        const needsReview = item.needsReview === true;
        const disputed = item.disputed === true;
        const disputeReason = typeof item.disputeReason === "string" && item.disputeReason.trim()
            ? item.disputeReason.trim()
            : undefined;
        if (!question) {
            throw new Error(`Q&A item at index ${i} is missing a non-empty "question".`);
        }
        if (skipped && !skipAllowed) {
            throw new Error(`Skipping questions is disabled by .vinisa.json policy ("skipAllowed": false). Answer item ${i} or pass --force.`);
        }
        if (!skipped && !disputed && !answer) {
            throw new Error(`Q&A item at index ${i} has an empty "answer". Provide the human's answer or set "skipped": true.`);
        }
        const quality = evaluateAnswerQuality({ answer, skipped, needsReview, disputed }, force);
        if (quality.error) {
            throw new Error(`Q&A item ${i}: ${quality.error}`);
        }
        if (quality.warning) {
            warnings.push(`Q&A item ${i}: ${quality.warning}`);
        }
        const symbol = typeof item.symbol === "string" && item.symbol.trim() ? item.symbol.trim() : undefined;
        const file = typeof item.file === "string" && item.file.trim() ? item.file.trim() : undefined;
        const lines = typeof item.lines === "string" && item.lines.trim()
            ? item.lines.trim()
            : typeof item.line === "number" && Number.isFinite(item.line)
                ? String(Math.round(item.line))
                : undefined;
        pairs.push({
            question: redactSecrets(question, redactTerms).text,
            answer: skipped ? "" : redactSecrets(answer, redactTerms).text,
            wordCount: quality.wordCount,
            ...(skipped ? { skipped: true } : {}),
            ...(needsReview ? { needsReview: true } : {}),
            ...(disputed ? { disputed: true } : {}),
            ...(disputeReason ? { disputeReason: redactSecrets(disputeReason, redactTerms).text } : {}),
            ...(symbol ? { symbol } : {}),
            ...(file ? { file } : {}),
            ...(lines ? { lines } : {}),
        });
    }
    return { pairs, warnings };
}
function tryGh(repoPath, args) {
    try {
        const stdout = execFileSync("gh", args, {
            cwd: repoPath,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        }).trim();
        return { ok: true, stdout };
    }
    catch (err) {
        return { ok: false, error: err.message };
    }
}
async function probeLocalEndpoint(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 800);
    try {
        const res = await fetch(url, { signal: controller.signal });
        return res.ok;
    }
    catch {
        return false;
    }
    finally {
        clearTimeout(timeout);
    }
}
async function main() {
    loadLocalEnv();
    const rawArgs = process.argv.slice(2);
    let parsedArgs;
    try {
        parsedArgs = parseArgs({
            args: rawArgs,
            allowPositionals: true,
            strict: true,
            options: {
                help: { type: "boolean", short: "h" },
                version: { type: "boolean", short: "v" },
                staged: { type: "boolean" },
                last: { type: "boolean" },
                commit: { type: "string" },
                base: { type: "string" },
                "max-files": { type: "string" },
                "qa-file": { type: "string" },
                "answers-json": { type: "string" },
                stdin: { type: "boolean" },
                mode: { type: "string" },
                model: { type: "string" },
                out: { type: "string" },
                markdown: { type: "boolean" },
                json: { type: "boolean" },
                force: { type: "boolean" },
                any: { type: "boolean" },
                "dry-run": { type: "boolean" },
                type: { type: "string" },
                preset: { type: "string" },
                from: { type: "string" },
                all: { type: "boolean" },
                "pr-body": { type: "string" },
                "pr-body-file": { type: "string" },
                since: { type: "string" },
                format: { type: "string" },
                repos: { type: "string" },
                jsonl: { type: "string" },
                "slack-webhook": { type: "string" },
                dir: { type: "string" },
                project: { type: "string" },
                server: { type: "string" },
                mock: { type: "boolean" },
                limit: { type: "string" },
                ask: { type: "boolean" },
                local: { type: "boolean" },
                title: { type: "string" },
                output: { type: "string" },
                "per-commit": { type: "boolean" },
                runner: { type: "string" },
                stacks: { type: "string" },
                "inline-stacks": { type: "boolean" },
                level: { type: "string" },
                sync: { type: "boolean" },
                "no-sync": { type: "boolean" },
            },
        });
    }
    catch (err) {
        console.error(`Error: ${err.message}\nRun "vinisa --help" for valid options.`);
        process.exit(2);
    }
    const { values, positionals } = parsedArgs;
    if (values.version) {
        console.log(`vinisa v${getCliVersion()}`);
        return;
    }
    if (values.help) {
        printHelp();
        return;
    }
    const knownCommands = new Set([
        "init",
        "link",
        "update-skills",
        "upgrade",
        "scan",
        "save",
        "sync",
        "check",
        "ci-check",
        "pr",
        "show",
        "search",
        "report",
        "digest",
        "analyze",
        "hook",
        "test-adapter",
        "doctor",
        "help",
    ]);
    const firstPos = positionals[0];
    let command = "scan";
    let targetPath = ".";
    if (firstPos && knownCommands.has(firstPos)) {
        command = firstPos;
        targetPath = positionals[1] ?? ".";
    }
    else if (firstPos) {
        command = "scan";
        targetPath = firstPos;
    }
    if (command === "help") {
        printHelp();
        return;
    }
    const outDir = typeof values.out === "string" ? values.out : undefined;
    const maxFilesRaw = typeof values["max-files"] === "string" ? Number.parseInt(values["max-files"], 10) : undefined;
    const maxFiles = maxFilesRaw && Number.isFinite(maxFilesRaw) && maxFilesRaw > 0 ? maxFilesRaw : undefined;
    let presetOverride;
    if (typeof values.preset === "string" && values.preset.trim()) {
        const p = values.preset.trim().toLowerCase();
        if (!PRESET_NAMES.has(p)) {
            throw new Error(`Invalid --preset "${values.preset}". Use: lite, standard, or strict.`);
        }
        presetOverride = p;
    }
    let skillLevelOverride;
    if (typeof values.level === "string" && values.level.trim()) {
        const lvl = values.level.trim().toLowerCase();
        if (!VALID_SKILL_LEVELS.has(lvl)) {
            throw new Error(`Invalid --level "${values.level}". Use: intern, junior, mid, or senior.`);
        }
        skillLevelOverride = lvl;
    }
    if (command === "upgrade") {
        const repoRoot = getGitRoot(targetPath);
        const stacksArg = typeof values.stacks === "string" && values.stacks.trim()
            ? values.stacks.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined;
        const res = await upgradeRepository({
            repoPath: repoRoot,
            fromUrl: typeof values.from === "string" ? values.from : undefined,
            runner: typeof values.runner === "string" ? values.runner : undefined,
            allIdes: Boolean(values.all),
            stacks: stacksArg,
            inlineStacks: Boolean(values["inline-stacks"]),
        });
        console.log(JSON.stringify(res, null, 2));
        return;
    }
    if (command === "link") {
        const repoRoot = getGitRoot(targetPath);
        const serverRaw = typeof values.server === "string" ? values.server.trim().replace(/\/+$/, "") : "";
        const projectId = typeof values.project === "string" ? values.project.trim() : "";
        if (!serverRaw || !projectId) {
            throw new Error('Usage: vinisa link [project-path] --server <url> --project <id> [--mock]');
        }
        if (!isAllowedRemoteUrl(serverRaw)) {
            throw new Error(`Invalid --server URL "${serverRaw}". Use https:// (or http://localhost for local dev).`);
        }
        const configPath = path.join(repoRoot, CONFIG_FILE_NAME);
        let existing = {};
        if (fs.existsSync(configPath)) {
            try {
                existing = JSON.parse(fs.readFileSync(configPath, "utf8"));
            }
            catch (err) {
                throw new Error(`Invalid existing ${CONFIG_FILE_NAME}: ${err.message}`);
            }
        }
        const extendsUrl = `${serverRaw}/api/v1/projects/${encodeURIComponent(projectId)}/policy`;
        const updated = {
            schemaVersion: typeof existing.schemaVersion === "number" ? existing.schemaVersion : CURRENT_SCHEMA_VERSION,
            ...existing,
            project: existing.project ?? projectId,
            extends: extendsUrl,
        };
        fs.writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
        console.log(JSON.stringify({
            linked: true,
            mocked: true,
            configPath,
            server: serverRaw,
            projectId,
            extends: extendsUrl,
            nextSteps: [
                `Commit ${CONFIG_FILE_NAME} (contains no secrets).`,
                "Add VINISA_HQ_TOKEN=<your-project-token> to your local .env file.",
                'When ready to backfill historical sessions, run: vinisa sync . --since 30d',
            ],
            note: values.mock
                ? "Mock mode: wrote link locally without contacting vinisa-hq."
                : "Live HQ handshake not yet enabled; wrote link locally (mock mode).",
        }, null, 2));
        return;
    }
    if (command === "init" || command === "update-skills") {
        const stacksArg = typeof values.stacks === "string" && values.stacks.trim()
            ? values.stacks.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined;
        const res = await initRepository({
            repoPath: targetPath,
            preset: presetOverride,
            fromUrl: typeof values.from === "string" ? values.from : undefined,
            runner: typeof values.runner === "string" ? values.runner : undefined,
            allIdes: Boolean(values.all),
            force: Boolean(values.force),
            skillsOnly: command === "update-skills",
            stacks: stacksArg,
            inlineStacks: Boolean(values["inline-stacks"]),
        });
        console.log(JSON.stringify(res, null, 2));
        console.error('Next step: Open Cursor, Claude Code, Copilot, or Antigravity and type "vinisa".');
        return;
    }
    if (command === "scan") {
        const repoRoot = getGitRoot(targetPath);
        loadLocalEnv(repoRoot);
        const preloadedConfig = await loadRepoConfigWithExtends(repoRoot, presetOverride);
        const explicitSingleTarget = Boolean(values.staged || values.last || values.commit);
        const usePerCommit = !explicitSingleTarget &&
            (Boolean(values["per-commit"]) || preloadedConfig.config.scopeMode === "per-commit");
        if (usePerCommit) {
            const perCommitResult = scanRepositoryPerCommit({
                repoPath: repoRoot,
                baseBranch: typeof values.base === "string" ? values.base : undefined,
                maxFiles,
                preloadedConfig,
                skillLevelOverride,
                outDir,
                force: Boolean(values.force),
            });
            console.log(JSON.stringify(perCommitResult, null, 2));
            return;
        }
        const result = scanRepository({
            repoPath: repoRoot,
            staged: Boolean(values.staged),
            last: Boolean(values.last),
            commit: typeof values.commit === "string" ? values.commit : undefined,
            baseBranch: typeof values.base === "string" ? values.base : undefined,
            maxFiles,
            preloadedConfig,
            skillLevelOverride,
        });
        if (!values.force) {
            const cached = findSessionByDiffHash(result.project, result.repoPath, result.diffHash, outDir);
            if (cached) {
                result.alreadyAnswered = true;
                result.cachedSessionId = cached.id;
            }
        }
        console.log(JSON.stringify(result, null, 2));
        return;
    }
    if (command === "save") {
        const repoRoot = getGitRoot(targetPath);
        loadLocalEnv(repoRoot);
        let rawQa = "";
        if (typeof values["qa-file"] === "string") {
            rawQa = fs.readFileSync(path.resolve(values["qa-file"]), "utf8");
        }
        else if (typeof values["answers-json"] === "string") {
            rawQa = values["answers-json"];
        }
        else if (values.stdin) {
            rawQa = readStdin();
        }
        else {
            throw new Error("Missing Q&A input. Pass --qa-file <path>, --answers-json '<json>', or --stdin.");
        }
        const modeRaw = typeof values.mode === "string" ? values.mode : "agent-skill";
        if (!VALID_MODES.has(modeRaw)) {
            throw new Error(`Invalid --mode "${modeRaw}". Use: agent-skill, local-llm, byok, or manual.`);
        }
        const mode = modeRaw;
        const preloadedConfig = await loadRepoConfigWithExtends(repoRoot, presetOverride);
        const scan = scanRepository({
            repoPath: repoRoot,
            staged: Boolean(values.staged),
            last: Boolean(values.last),
            commit: typeof values.commit === "string" ? values.commit : undefined,
            baseBranch: typeof values.base === "string" ? values.base : undefined,
            maxFiles,
            preloadedConfig,
            skillLevelOverride,
        });
        const allowSkip = Boolean(values.force) || scan.policy.skipAllowed;
        const { pairs: qa, warnings: qualityWarnings } = parseQaPairs(rawQa, allowSkip, preloadedConfig.config.redactTerms, Boolean(values.force));
        for (const w of qualityWarnings) {
            console.error(`Note: ${w}`);
        }
        const existingForHash = findSessionByDiffHash(scan.project, scan.repoPath, scan.diffHash, outDir);
        const effectiveSkillLevel = resolveEffectiveSkillLevel(preloadedConfig.config, skillLevelOverride);
        const session = {
            id: new Date().toISOString(),
            mode,
            branch: scan.branch,
            commitSha: scan.commitSha,
            diffSource: scan.diffSource,
            diffRange: scan.diffRange,
            diffHash: scan.diffHash,
            riskLevel: scan.riskLevel,
            ...(effectiveSkillLevel ? { skillLevel: effectiveSkillLevel } : {}),
            configSource: preloadedConfig.source,
            ...(preloadedConfig.skillVersionHash ? { skillVersionHash: preloadedConfig.skillVersionHash } : {}),
            files: scan.topFiles.map((f) => f.path),
            ...(typeof values.model === "string" && values.model.trim() ? { model: values.model.trim() } : {}),
            ...(existingForHash?.issueNumber !== undefined ? { issueNumber: existingForHash.issueNumber } : {}),
            qa,
        };
        const savedPath = appendSession(scan.project, scan.repoPath, session, outDir);
        // P0.1: save is strictly local-only by default. Opt in to immediate sync with --sync or VINISA_AUTO_SYNC=1.
        const explicitNoSync = Boolean(values["no-sync"]) ||
            process.env.VINISA_NO_SYNC === "1" ||
            process.env.VINISA_SKIP_SYNC === "1";
        const wantsSync = !explicitNoSync &&
            (Boolean(values.sync) || process.env.VINISA_AUTO_SYNC === "1");
        const configuredTargets = resolveEffectiveSyncTargets(preloadedConfig.config);
        const syncTargets = wantsSync ? configuredTargets : {};
        const syncOutcomes = await syncSessionTargets(scan.project, scan.repoPath, session, syncTargets, {
            allowedSyncRepos: preloadedConfig.config.allowedSyncRepos,
        });
        const attemptedEntries = Object.entries(syncOutcomes).filter(([, o]) => o.attempted);
        for (const [targetId, outcome] of attemptedEntries) {
            updateSessionTargetResult(scan.project, scan.repoPath, session.id, targetId, {
                synced: outcome.ok,
                ...(outcome.ok
                    ? {
                        syncedAt: new Date().toISOString(),
                        ...(outcome.issueNumber !== undefined ? { issueNumber: outcome.issueNumber } : {}),
                        ...(outcome.target ? { issueUrl: outcome.target } : {}),
                    }
                    : { error: outcome.error }),
            }, outDir);
        }
        const syncNote = wantsSync
            ? attemptedEntries.length > 0
                ? `pushed ${attemptedEntries.filter(([, o]) => o.ok).length}/${attemptedEntries.length} target(s)`
                : "no targets attempted"
            : Object.keys(configuredTargets).length > 0
                ? `skipped (local-only; run "vinisa sync ." to push to ${Object.keys(configuredTargets).join(", ")})`
                : "local-only (no syncTargets configured)";
        if (values.markdown) {
            console.log(formatWalkthroughMarkdown(session));
            console.error(`Saved session to ${savedPath}`);
            console.error(`Sync: ${syncNote}`);
            for (const [targetId, outcome] of attemptedEntries) {
                console.error(outcome.ok
                    ? `[${targetId}] Synced to ${outcome.target}`
                    : `[${targetId}] Sync pending (offline/error): ${outcome.error} — run "vinisa sync" to retry.`);
            }
        }
        else {
            console.log(JSON.stringify({
                saved: true,
                file: savedPath,
                project: scan.project,
                commitSha: session.commitSha,
                branch: session.branch,
                diffHash: session.diffHash,
                questionsSaved: session.qa.length,
                syncStatus: syncNote,
                ...(attemptedEntries.length > 0 ? { syncResults: syncOutcomes } : {}),
            }, null, 2));
        }
        return;
    }
    if (command === "sync") {
        if (process.env.VINISA_SKIP_SYNC === "1" ||
            process.env.VINISA_NO_SYNC === "1") {
            console.log(JSON.stringify({ syncedCount: 0, failedCount: 0, skippedByEnv: true, note: "Sync skipped by VINISA_SKIP_SYNC/VINISA_NO_SYNC." }, null, 2));
            return;
        }
        const repoPath = getGitRoot(targetPath);
        loadLocalEnv(repoPath);
        const loaded = await loadRepoConfigWithExtends(repoPath, presetOverride);
        const project = getProjectName(repoPath, loaded.config.project);
        const syncTargets = resolveEffectiveSyncTargets(loaded.config);
        const targetIds = Object.keys(syncTargets);
        if (targetIds.length === 0) {
            console.log(JSON.stringify({
                syncedCount: 0,
                failedCount: 0,
                note: "No syncTargets configured (set syncTargets in .vinisa.json or VINISA_SYNC_URL in .env).",
            }, null, 2));
            return;
        }
        const log = loadProjectLog(project, repoPath, outDir);
        const sinceArg = typeof values.since === "string" && values.since.trim() && !values.all
            ? values.since.trim()
            : undefined;
        const sinceDate = sinceArg ? parseSinceToDate(sinceArg) : null;
        if (sinceArg && !sinceDate) {
            throw new Error(`Invalid --since value "${sinceArg}". Use e.g. 7d, 30d, 12h, or an ISO date.`);
        }
        const pending = log.sessions.filter((s) => {
            if (sinceDate) {
                const ts = Date.parse(s.id);
                if (Number.isFinite(ts) && ts < sinceDate.getTime()) {
                    return false;
                }
            }
            return targetIds.some((id) => s.syncResults?.[id]?.synced !== true);
        });
        if (pending.length === 0) {
            console.log(JSON.stringify({ project, targets: targetIds, pendingChecked: 0, syncedCount: 0, failedCount: 0, note: "No pending receipts to sync." }, null, 2));
            return;
        }
        let syncedCount = 0;
        let failedCount = 0;
        for (const s of pending) {
            const outcomes = await syncSessionTargets(project, repoPath, s, syncTargets, {
                allowedSyncRepos: loaded.config.allowedSyncRepos,
            });
            for (const [targetId, outcome] of Object.entries(outcomes)) {
                if (outcome.skipped)
                    continue;
                if (outcome.ok) {
                    syncedCount += 1;
                    updateSessionTargetResult(project, repoPath, s.id, targetId, {
                        synced: true,
                        syncedAt: new Date().toISOString(),
                        ...(outcome.issueNumber !== undefined ? { issueNumber: outcome.issueNumber } : {}),
                        ...(outcome.target ? { issueUrl: outcome.target } : {}),
                    }, outDir);
                }
                else {
                    failedCount += 1;
                    updateSessionTargetResult(project, repoPath, s.id, targetId, { synced: false, error: outcome.error }, outDir);
                }
            }
        }
        console.log(JSON.stringify({ project, targets: targetIds, pendingChecked: pending.length, syncedCount, failedCount }, null, 2));
        return;
    }
    if (command === "check") {
        const checkModeRaw = typeof values.mode === "string" ? values.mode.trim().toLowerCase() : "require";
        if (checkModeRaw !== "warn" && checkModeRaw !== "require") {
            throw new Error(`Invalid --mode "${values.mode}" for check. Use "warn" or "require".`);
        }
        const isWarnMode = checkModeRaw === "warn";
        const repoRoot = getGitRoot(targetPath);
        loadLocalEnv(repoRoot);
        const preloadedConfig = await loadRepoConfigWithExtends(repoRoot, presetOverride);
        const explicitSingleTarget = Boolean(values.staged || values.last || values.commit);
        if (!explicitSingleTarget && (Boolean(values["per-commit"]) || preloadedConfig.config.scopeMode === "per-commit")) {
            const perCommit = scanRepositoryPerCommit({
                repoPath: repoRoot,
                baseBranch: typeof values.base === "string" ? values.base : undefined,
                maxFiles,
                preloadedConfig,
                outDir,
            });
            if (perCommit.pendingCount === 0) {
                console.log(`PASS: All ${perCommit.totalCommitsScanned} commit(s) verified or low-risk (${perCommit.alreadyAnsweredCount} answered, ${perCommit.skippedLowRiskCount} skipped).`);
                return;
            }
            const msg = `MISSING RECEIPT: ${perCommit.pendingCount} unverified commit(s) in ${perCommit.project} (${perCommit.range}). Run "vinisa scan . --per-commit" (bypass once: VINISA_SKIP_HOOK=1).`;
            if (isWarnMode) {
                console.log(`WARN: ${msg}`);
                return;
            }
            console.error(msg);
            process.exit(1);
        }
        const scan = scanRepository({
            repoPath: repoRoot,
            staged: Boolean(values.staged),
            last: Boolean(values.last),
            commit: typeof values.commit === "string" ? values.commit : undefined,
            baseBranch: typeof values.base === "string" ? values.base : undefined,
            maxFiles,
            preloadedConfig,
        });
        if (scan.skippedLowRisk) {
            console.log(`PASS: ${scan.skipReason ?? "Low-risk diff."}`);
            return;
        }
        const cached = findSessionByDiffHash(scan.project, scan.repoPath, scan.diffHash, outDir);
        if (cached) {
            console.log(`PASS: Comprehension receipt found for diffHash ${scan.diffHash} (${cached.id}).`);
            return;
        }
        const scopeHint = values.staged ? " --staged" : values.last ? " --last" : "";
        const msg = `MISSING RECEIPT: No walkthrough for ${scan.project} (${scan.diffRange}, risk=${scan.riskLevel}, diffHash=${scan.diffHash}). Run the vinisa skill or "vinisa scan .${scopeHint}" (bypass once: VINISA_SKIP_HOOK=1).`;
        if (isWarnMode) {
            console.log(`WARN: ${msg}`);
            return;
        }
        console.error(msg);
        process.exit(1);
    }
    if (command === "ci-check") {
        const repoRoot = getGitRoot(targetPath);
        loadLocalEnv(repoRoot);
        const preloadedConfig = await loadRepoConfigWithExtends(repoRoot, presetOverride);
        const baseFromEnv = process.env.GITHUB_BASE_REF?.trim();
        const scan = scanRepository({
            repoPath: repoRoot,
            baseBranch: typeof values.base === "string" ? values.base : baseFromEnv || undefined,
            maxFiles,
            preloadedConfig,
        });
        const ciModeRaw = typeof values.mode === "string" ? values.mode.trim().toLowerCase() : "warn";
        if (ciModeRaw !== "warn" && ciModeRaw !== "require") {
            throw new Error(`Invalid --mode "${values.mode}" for ci-check. Use "warn" or "require".`);
        }
        let prBody = "";
        if (typeof values["pr-body-file"] === "string") {
            prBody = fs.readFileSync(path.resolve(values["pr-body-file"]), "utf8");
        }
        else if (typeof values["pr-body"] === "string") {
            prBody = values["pr-body"];
        }
        else {
            prBody = readPrBodyFromGitHubEvent();
        }
        const result = evaluateCiCheck(scan, prBody, ciModeRaw);
        if (result.status === "warn") {
            console.log(`::warning::${result.message}`);
        }
        else if (result.status === "fail") {
            console.error(`::error::${result.message}`);
            process.exit(1);
        }
        else {
            console.log(result.message);
        }
        return;
    }
    if (command === "pr") {
        const repoRoot = getGitRoot(targetPath);
        loadLocalEnv(repoRoot);
        const preloadedConfig = await loadRepoConfigWithExtends(repoRoot, presetOverride);
        const scan = scanRepository({
            repoPath: repoRoot,
            staged: Boolean(values.staged),
            last: Boolean(values.last),
            commit: typeof values.commit === "string" ? values.commit : undefined,
            baseBranch: typeof values.base === "string" ? values.base : undefined,
            maxFiles,
            preloadedConfig,
        });
        let session = findSessionByDiffHash(scan.project, scan.repoPath, scan.diffHash, outDir);
        if (!session && values.any) {
            const log = loadProjectLog(scan.project, scan.repoPath, outDir);
            session = log.sessions.length > 0 ? log.sessions[log.sessions.length - 1] : null;
        }
        if (!session) {
            throw new Error(`No saved session found for ${scan.project} (diffHash=${scan.diffHash}). Run scan/save first, or pass --any to use the latest session.`);
        }
        const walkthrough = formatWalkthroughMarkdown(session);
        if (values["dry-run"]) {
            console.log(walkthrough);
            return;
        }
        const view = tryGh(scan.repoPath, ["pr", "view", "--json", "number,body,url"]);
        if (!view.ok) {
            console.log(walkthrough);
            console.error(`Note: Could not attach to PR via gh CLI (no open PR or gh not installed/authenticated). Copy the walkthrough above manually.`);
            return;
        }
        const prInfo = JSON.parse(view.stdout);
        const updatedBody = mergeWalkthroughIntoBody(prInfo.body ?? "", walkthrough);
        const edit = tryGh(scan.repoPath, ["pr", "edit", String(prInfo.number), "--body", updatedBody]);
        if (!edit.ok) {
            console.log(walkthrough);
            console.error(`Note: Failed to update PR #${prInfo.number}: ${edit.error}`);
            return;
        }
        console.log(JSON.stringify({
            updated: true,
            prNumber: prInfo.number,
            url: prInfo.url,
            diffHash: session.diffHash,
        }, null, 2));
        return;
    }
    if (command === "hook") {
        const action = positionals[1];
        const hookRepoTarget = positionals[2] ?? ".";
        if (action !== "install" && action !== "uninstall") {
            throw new Error('Usage: vinisa hook <install|uninstall> [project-path] [--type pre-commit|pre-push|post-commit]');
        }
        const hookTypeRaw = typeof values.type === "string" ? values.type : "pre-commit";
        if (hookTypeRaw !== "pre-commit" && hookTypeRaw !== "pre-push" && hookTypeRaw !== "post-commit") {
            throw new Error(`Invalid --type "${hookTypeRaw}". Use "pre-commit", "pre-push", or "post-commit".`);
        }
        const hookType = hookTypeRaw;
        const hookModeRaw = typeof values.mode === "string" ? values.mode.trim().toLowerCase() : "warn";
        if (hookModeRaw !== "warn" && hookModeRaw !== "require") {
            throw new Error(`Invalid --mode "${values.mode}" for hook. Use "warn" (default) or "require".`);
        }
        const hookMode = hookModeRaw;
        const repoRoot = getGitRoot(hookRepoTarget);
        const customRunner = typeof values.runner === "string" ? values.runner : undefined;
        const result = action === "install"
            ? installHook(repoRoot, hookType, customRunner, hookMode)
            : uninstallHook(repoRoot, hookType);
        console.log(JSON.stringify(result, null, 2));
        return;
    }
    if (command === "show") {
        const repoPath = getGitRoot(targetPath);
        loadLocalEnv(repoPath);
        const loaded = await loadRepoConfigWithExtends(repoPath, presetOverride);
        const project = getProjectName(repoPath, loaded.config.project);
        const logPath = getLogFilePath(project, outDir, repoPath);
        const log = loadProjectLog(project, repoPath, outDir);
        if (values.json) {
            console.log(JSON.stringify(log, null, 2));
            return;
        }
        if (log.sessions.length === 0) {
            console.log(`No saved sessions found for "${project}" (${logPath}).`);
            return;
        }
        if (values.markdown) {
            console.log(formatWalkthroughMarkdown(log.sessions[log.sessions.length - 1]));
            return;
        }
        console.log(`Project: ${log.project} (${log.sessions.length} session(s)) — ${logPath}\n`);
        for (const s of log.sessions) {
            console.log(`[${s.id}] ${s.branch}@${s.commitSha} | risk=${s.riskLevel} | hash=${s.diffHash} | mode=${s.mode}`);
            for (const qa of s.qa) {
                console.log(`  Q: ${qa.question}`);
                console.log(`  A: ${qa.skipped ? "[SKIPPED]" : qa.answer}`);
            }
            console.log("");
        }
        return;
    }
    if (command === "analyze") {
        const sinceDate = parseSinceToDate(typeof values.since === "string" ? values.since : "30d");
        const format = typeof values.format === "string" ? values.format.trim().toLowerCase() : values.json ? "json" : "markdown";
        if (format !== "markdown" && format !== "md" && format !== "json") {
            throw new Error(`Invalid --format "${values.format}" for analyze. Use: markdown or json.`);
        }
        let items = [];
        if (typeof values.repos === "string" && values.repos.trim()) {
            const repoList = values.repos
                .split(",")
                .map((r) => r.trim())
                .filter(Boolean);
            const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
            items = await fetchGitHubSearchables(repoList, { token });
        }
        else if (typeof values.jsonl === "string" && values.jsonl.trim()) {
            items = loadJsonlSearchables(values.jsonl.trim());
        }
        else {
            const analyzeDir = typeof values.dir === "string" ? values.dir : positionals[1] ?? outDir ?? ".";
            items = loadLocalSearchables(analyzeDir);
        }
        const baseReport = buildSkillGapReport(items, {
            since: sinceDate,
            project: typeof values.project === "string" ? values.project : undefined,
        });
        let finalReport = baseReport;
        if ((values.ask || values.local) && baseReport.items.length > 0) {
            const provider = await detectLlmProvider({
                localOnly: Boolean(values.local),
                model: typeof values.model === "string" ? values.model : undefined,
            });
            if (provider) {
                const refined = await refineItemsWithLlm(baseReport.items, provider);
                finalReport = buildSkillGapReport(items, {
                    since: sinceDate,
                    project: typeof values.project === "string" ? values.project : undefined,
                    analyzedItems: refined.items,
                    mode: refined.refinedCount > 0 ? "llm" : "heuristic",
                    llmProvider: `${provider.provider}:${provider.model}`,
                    ...(refined.refinedCount === 0
                        ? { note: "LLM returned no valid JSON tags; fell back to heuristic classification." }
                        : {}),
                });
            }
            else {
                finalReport = {
                    ...baseReport,
                    note: values.local
                        ? "No local LLM detected (Ollama/LM Studio); used built-in heuristic analysis."
                        : "No LLM provider detected; used built-in heuristic analysis.",
                };
            }
        }
        const outputText = format === "json" ? JSON.stringify(finalReport, null, 2) : formatSkillGapMarkdown(finalReport);
        if (typeof values.output === "string" && values.output.trim()) {
            const outPath = path.resolve(values.output.trim());
            fs.writeFileSync(outPath, outputText + "\n", "utf8");
            console.log(`Wrote skill-gap analysis to ${outPath}`);
        }
        else {
            console.log(outputText);
        }
        return;
    }
    if (command === "search") {
        const query = positionals.slice(1).join(" ").trim();
        if (!query) {
            throw new Error('Usage: vinisa search "<query>" [--dir <path> | --jsonl <path> | --repos a,b] [--json]');
        }
        const limitRaw = typeof values.limit === "string" ? Number.parseInt(values.limit, 10) : 8;
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 8;
        let items = [];
        if (typeof values.repos === "string" && values.repos.trim()) {
            const repoList = values.repos
                .split(",")
                .map((r) => r.trim())
                .filter(Boolean);
            const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
            items = await fetchGitHubSearchables(repoList, { token });
        }
        else if (typeof values.jsonl === "string" && values.jsonl.trim()) {
            items = loadJsonlSearchables(values.jsonl.trim());
        }
        else {
            const searchDir = typeof values.dir === "string" ? values.dir : outDir ?? ".";
            items = loadLocalSearchables(searchDir);
        }
        const hits = searchQaItems(items, query, {
            project: typeof values.project === "string" ? values.project : undefined,
            limit,
        });
        const shouldAsk = Boolean(values.ask || values.local);
        let synthesizedAnswer;
        let synthesizedWith;
        if (shouldAsk && hits.length > 0) {
            const provider = await detectLlmProvider({
                localOnly: Boolean(values.local),
                model: typeof values.model === "string" ? values.model : undefined,
            });
            if (!provider) {
                throw new Error(values.local
                    ? "No local LLM found. Start Ollama (localhost:11434) or LM Studio (localhost:1234), or omit --local to use BYOK env keys."
                    : "No LLM available for --ask. Set OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY, or start Ollama / LM Studio.");
            }
            synthesizedAnswer = await synthesizeSearchAnswer(query, hits, provider);
            synthesizedWith = { provider: provider.provider, model: provider.model };
        }
        if (values.json) {
            console.log(JSON.stringify({
                query,
                totalHits: hits.length,
                ...(synthesizedAnswer ? { answer: synthesizedAnswer, llm: synthesizedWith } : {}),
                hits,
            }, null, 2));
        }
        else if (synthesizedAnswer) {
            console.log(`${synthesizedAnswer}\n\n(Synthesized via ${synthesizedWith?.provider}:${synthesizedWith?.model} from ${hits.length} record(s))`);
        }
        else {
            console.log(formatSearchHits(hits, query));
        }
        return;
    }
    if (command === "report") {
        const since = parseSinceToDate(typeof values.since === "string" ? values.since : "14d");
        const fmtRaw = typeof values.format === "string" ? values.format.trim().toLowerCase() : "md";
        if (fmtRaw !== "md" && fmtRaw !== "markdown" && fmtRaw !== "html" && fmtRaw !== "json") {
            throw new Error(`Invalid --format "${values.format}". Use: md, html, or json.`);
        }
        let redactTerms = [];
        try {
            const repoRoot = getGitRoot(targetPath);
            const loaded = await loadRepoConfigWithExtends(repoRoot, presetOverride);
            redactTerms = loaded.config.redactTerms;
        }
        catch {
            // Running outside a git repo is fine for report aggregation.
        }
        let sessions = [];
        if (typeof values.repos === "string" && values.repos.trim()) {
            const repoList = values.repos
                .split(",")
                .map((r) => r.trim())
                .filter(Boolean);
            const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
            sessions = await fetchGitHubReportSessions(repoList, { since, token, redactTerms });
        }
        else if (typeof values.jsonl === "string" && values.jsonl.trim()) {
            sessions = loadJsonlReportSessions(values.jsonl.trim(), redactTerms);
        }
        else {
            const reportDir = typeof values.dir === "string" ? values.dir : positionals[1] ?? outDir ?? ".";
            sessions = loadLocalReportSessions(reportDir, redactTerms);
        }
        const report = buildDeliveryReport(sessions, {
            since,
            project: typeof values.project === "string" ? values.project : undefined,
            title: typeof values.title === "string" ? values.title : undefined,
        });
        const outputText = fmtRaw === "json"
            ? JSON.stringify(report, null, 2)
            : fmtRaw === "html"
                ? formatDeliveryReportHtml(report)
                : formatDeliveryReportMarkdown(report);
        if (typeof values.output === "string" && values.output.trim()) {
            const dest = path.resolve(values.output.trim());
            fs.writeFileSync(dest, `${outputText}\n`, "utf8");
            console.log(JSON.stringify({
                written: true,
                file: dest,
                format: fmtRaw === "markdown" ? "md" : fmtRaw,
                totalSessions: report.totalSessions,
                totalQuestionsAnswered: report.totalQuestionsAnswered,
            }, null, 2));
        }
        else {
            console.log(outputText);
        }
        return;
    }
    if (command === "digest") {
        const since = parseSinceToDate(typeof values.since === "string" ? values.since : "7d");
        const fmtRaw = typeof values.format === "string" ? values.format.trim().toLowerCase() : "markdown";
        if (fmtRaw !== "markdown" && fmtRaw !== "slack" && fmtRaw !== "json") {
            throw new Error(`Invalid --format "${values.format}". Use: markdown, slack, or json.`);
        }
        let records = [];
        if (typeof values.repos === "string" && values.repos.trim()) {
            const repoList = values.repos
                .split(",")
                .map((r) => r.trim())
                .filter(Boolean);
            const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
            records = await fetchGitHubDigestRecords(repoList, { since, token });
        }
        else if (typeof values.jsonl === "string" && values.jsonl.trim()) {
            records = loadJsonlDigestRecords(values.jsonl.trim());
        }
        else {
            const scanDir = positionals[1] ?? outDir ?? ".";
            records = loadLocalDigestRecords(scanDir);
        }
        const summary = buildDigestSummary(records, since);
        const slackWebhook = (typeof values["slack-webhook"] === "string" ? values["slack-webhook"].trim() : "") ||
            process.env.VINISA_SLACK_WEBHOOK?.trim() ||
            "";
        if (slackWebhook) {
            const payload = formatDigestSlackPayload(summary);
            const res = await fetch(slackWebhook, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                throw new Error(`Slack webhook failed: HTTP ${res.status} ${res.statusText}`);
            }
            console.error(`Posted digest to Slack webhook.`);
        }
        if (fmtRaw === "json") {
            console.log(JSON.stringify(summary, null, 2));
        }
        else if (fmtRaw === "slack") {
            console.log(JSON.stringify(formatDigestSlackPayload(summary), null, 2));
        }
        else {
            console.log(formatDigestMarkdown(summary));
        }
        return;
    }
    if (command === "test-adapter") {
        const repoRoot = getGitRoot(targetPath);
        loadLocalEnv(repoRoot);
        const loaded = await loadRepoConfigWithExtends(repoRoot, presetOverride);
        const targets = resolveEffectiveSyncTargets(loaded.config);
        const result = await testSyncTargets(repoRoot, targets, {
            allowedSyncRepos: loaded.config.allowedSyncRepos,
        });
        if (values.json) {
            console.log(JSON.stringify(result, null, 2));
        }
        else {
            for (const r of result.results) {
                const line = `[${r.id}] ${r.message}`;
                if (r.ok) {
                    console.log(`PASS: ${line}`);
                }
                else {
                    console.error(`FAIL: ${line}`);
                }
            }
        }
        if (!result.ok) {
            process.exit(1);
        }
        return;
    }
    if (command === "doctor") {
        const cliPath = fileURLToPath(import.meta.url);
        const runningFromNpxCache = /_npx[\\/]/.test(cliPath);
        const checks = {
            version: getCliVersion(),
            node: process.version,
            cwd: process.cwd(),
            cliPath,
            ...(runningFromNpxCache
                ? {
                    cacheWarning: "Running from _npx cache. Run npx --yes vinisa-cli@latest or clear stale _npx entries if flags look outdated.",
                }
                : {}),
        };
        try {
            const repoPath = getGitRoot(targetPath);
            loadLocalEnv(repoPath);
            const loaded = await loadRepoConfigWithExtends(repoPath, presetOverride);
            checks.gitRepo = {
                ok: true,
                project: getProjectName(repoPath, loaded.config.project),
                repoPath,
                configSource: loaded.source,
                schemaVersion: loaded.config.schemaVersion ?? "unversioned",
                ...(loaded.config.schemaVersion !== CURRENT_SCHEMA_VERSION && loaded.source !== "default"
                    ? { upgradeHint: 'Run "vinisa upgrade ." to migrate .vinisa.json, refresh skills, and update hooks.' }
                    : {}),
            };
        }
        catch (err) {
            checks.gitRepo = { ok: false, error: err.message };
        }
        const ghCheck = tryGh(process.cwd(), ["--version"]);
        checks.ghCli = ghCheck.ok ? { ok: true, version: ghCheck.stdout.split("\n")[0] } : { ok: false };
        checks.githubIssueSync = {
            tokenPresent: Boolean(process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()),
            leastPrivilegeScope: "Fine-grained PAT: Issues (Read and write) + Metadata (Read-only)",
        };
        const envKeys = [
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "GEMINI_API_KEY",
            "OPENROUTER_API_KEY",
        ].filter((k) => Boolean(process.env[k]));
        const [ollamaOk, lmStudioOk] = await Promise.all([
            probeLocalEndpoint("http://localhost:11434/api/tags"),
            probeLocalEndpoint("http://localhost:1234/v1/models"),
        ]);
        checks.optionalLlm = {
            byokEnvKeysPresent: envKeys,
            ollamaReachable: ollamaOk,
            lmStudioReachable: lmStudioOk,
            note: "None required in agent-skill mode (uses the active AI chat session).",
        };
        console.log(JSON.stringify(checks, null, 2));
        return;
    }
    throw new Error(`Unknown command: ${command}`);
}
main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
});
