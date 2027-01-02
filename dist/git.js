import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { computeQuestionBudget, loadRepoConfig, resolveEffectiveSkillLevel, resolveEffectiveSyncTargets, } from "./config.js";
import { redactSecrets } from "./redact.js";
import { computeOverallRisk, scoreFileRisk } from "./risk.js";
import { matchDiffStacks } from "./stacks.js";
import { findSessionByDiffHash } from "./storage.js";
import { extractAddedUnits } from "./units.js";
const GENERATED_FILE_PATTERNS = [
    /\.designer\.cs$/i,
    /\.g\.cs$/i,
    /\.g\.i\.cs$/i,
    /modelsnapshot\.cs$/i,
    /\.generated\.[a-z0-9]+$/i,
    /\.min\.(js|css)$/i,
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock)$/i,
];
function isGeneratedNoiseFile(filePath) {
    const norm = filePath.replace(/\\/g, "/");
    return GENERATED_FILE_PATTERNS.some((re) => re.test(norm));
}
function classifyFileLayer(filePath) {
    const norm = filePath.replace(/\\/g, "/").toLowerCase();
    if (/(^|\/)(migrations|db|database|data|sql)(\/|$)|\.(sql|prisma)$/i.test(norm))
        return "data";
    if (/(^|\/)(program|startup)\.cs$|\.(json|ya?ml|toml|config|csproj|sln)$/i.test(norm))
        return "config";
    if (/\.(razor|xaml|cshtml|tsx|jsx|vue|svelte|html|css|scss)$/i.test(norm))
        return "ui";
    const topDir = norm.includes("/") ? norm.split("/")[0] : "";
    if (topDir && !["src", "app", "lib"].includes(topDir))
        return topDir;
    if (/(services?|handlers?|controllers?|endpoints?)/i.test(norm))
        return "service";
    if (/(models?|entities?|dtos?|domain|core)/i.test(norm))
        return "domain";
    const ext = norm.includes(".") ? norm.slice(norm.lastIndexOf(".") + 1) : "misc";
    return `code:${ext}`;
}
function parseNameStatus(raw) {
    const map = new Map();
    for (const line of raw.split(/\r?\n/)) {
        if (!line.trim())
            continue;
        const cols = line.split("\t");
        if (cols.length < 2)
            continue;
        const code = cols[0].trim().charAt(0).toUpperCase();
        const targetPath = (cols.length >= 3 ? cols[2] : cols[1]).trim().replace(/\\/g, "/");
        if (code === "A" || code === "M" || code === "D" || code === "R") {
            map.set(targetPath, code);
        }
    }
    return map;
}
function runGit(repoPath, args) {
    return execFileSync("git", ["-C", repoPath, ...args], {
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
}
function tryGit(repoPath, args) {
    try {
        return runGit(repoPath, args);
    }
    catch {
        return null;
    }
}
export function getGitRoot(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        const root = runGit(resolved, ["rev-parse", "--show-toplevel"]).trim();
        return path.normalize(root);
    }
    catch {
        throw new Error(`Not a Git repository: ${resolved}`);
    }
}
export function getProjectName(repoRoot, configProject) {
    const trimmed = configProject?.trim();
    return trimmed || path.basename(repoRoot);
}
export function assertSafeGitRef(ref, label) {
    const trimmed = ref.trim();
    if (!trimmed) {
        throw new Error(`Invalid ${label}: value cannot be empty.`);
    }
    if (trimmed.startsWith("-")) {
        throw new Error(`Unsafe ${label} "${trimmed}": Git refs must not start with "-".`);
    }
    if (/[\s\0\r\n]/.test(trimmed) || trimmed.includes("..")) {
        throw new Error(`Unsafe ${label} "${trimmed}": contains disallowed whitespace or range characters.`);
    }
    return trimmed;
}
function detectBaseRef(repoRoot, requestedBase) {
    const safeBase = requestedBase ? assertSafeGitRef(requestedBase, "baseBranch") : undefined;
    const candidates = safeBase
        ? [safeBase, `origin/${safeBase}`]
        : ["origin/main", "main", "origin/master", "master", "origin/develop", "develop"];
    for (const ref of candidates) {
        if (tryGit(repoRoot, ["rev-parse", "--verify", "--end-of-options", ref]) !== null) {
            return ref;
        }
    }
    return null;
}
function splitDiffByFile(rawDiff) {
    const map = new Map();
    if (!rawDiff)
        return map;
    const chunks = rawDiff.split(/^diff --git /m);
    for (const chunk of chunks) {
        if (!chunk.trim())
            continue;
        const firstLine = chunk.split("\n", 1)[0] ?? "";
        const match = /^a\/(.+?)\s+b\/(.+)$/.exec(firstLine);
        const filePath = match ? match[2] : firstLine.trim();
        map.set(filePath, `diff --git ${chunk}`);
    }
    return map;
}
function parseNumstat(numstat) {
    if (!numstat.trim())
        return [];
    const entries = [];
    for (const line of numstat.split("\n")) {
        const parts = line.split("\t");
        if (parts.length < 3)
            continue;
        const additions = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
        const deletions = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
        const rawPath = parts.slice(2).join("\t");
        const normalized = rawPath.includes(" => ")
            ? rawPath.replace(/\{[^}]*=>\s*([^}]*)\}/g, "$1").replace(/^.*=>\s*/, "")
            : rawPath;
        entries.push({ path: normalized, additions, deletions });
    }
    return entries;
}
export function scanRepository(options) {
    const repoPath = getGitRoot(options.repoPath);
    const loadedConfig = options.preloadedConfig ?? loadRepoConfig(repoPath);
    const cfg = loadedConfig.config;
    const project = getProjectName(repoPath, cfg.project);
    const branch = tryGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() || "DETACHED";
    const commitSha = tryGit(repoPath, ["rev-parse", "--short", "HEAD"])?.trim() || "NO_COMMITS";
    const maxFiles = options.maxFiles ?? cfg.maxFiles;
    const maxChangedFiles = cfg.maxChangedFiles;
    const maxDiffChars = options.maxDiffChars ?? cfg.maxDiffChars;
    const requestedBase = options.baseBranch ?? cfg.baseBranch;
    let diffSource;
    let diffRange;
    let diffArgs;
    let numstatArgs;
    let commitMessages = [];
    if (options.staged) {
        diffSource = "staged";
        diffRange = "--cached";
        diffArgs = ["diff", "--cached", "-U10"];
        numstatArgs = ["diff", "--cached", "--numstat"];
    }
    else if (options.commit) {
        const safeCommit = assertSafeGitRef(options.commit, "commit");
        diffSource = "commit";
        diffRange = `${safeCommit}~1..${safeCommit}`;
        diffArgs = ["show", "-U10", "--format=", safeCommit, "--"];
        numstatArgs = ["show", "--numstat", "--format=", safeCommit, "--"];
        const msg = tryGit(repoPath, ["log", "-1", "--pretty=%s", safeCommit, "--"]);
        if (msg?.trim())
            commitMessages = [msg.trim()];
    }
    else if (options.last) {
        diffSource = "last-commit";
        diffRange = "HEAD~1..HEAD";
        const hasParent = tryGit(repoPath, ["rev-parse", "--verify", "HEAD~1"]) !== null;
        diffArgs = hasParent ? ["diff", "HEAD~1..HEAD", "-U10"] : ["show", "HEAD", "-U10", "--format="];
        numstatArgs = hasParent ? ["diff", "HEAD~1..HEAD", "--numstat"] : ["show", "HEAD", "--numstat", "--format="];
        const msg = tryGit(repoPath, ["log", "-1", "--pretty=%s", "HEAD"]);
        if (msg?.trim())
            commitMessages = [msg.trim()];
    }
    else {
        const baseRef = detectBaseRef(repoPath, requestedBase);
        const stagedStat = tryGit(repoPath, ["diff", "--cached", "--numstat"])?.trim() ?? "";
        const wtStat = tryGit(repoPath, ["diff", "--numstat"])?.trim() ?? "";
        const branchAhead = baseRef && branch !== baseRef && branch !== baseRef.replace(/^origin\//, "")
            ? (tryGit(repoPath, ["diff", `${baseRef}...HEAD`, "--numstat"])?.trim() ?? "")
            : "";
        if (branchAhead) {
            diffSource = "branch";
            diffRange = `${baseRef}...HEAD`;
            diffArgs = ["diff", `${baseRef}...HEAD`, "-U10"];
            numstatArgs = ["diff", `${baseRef}...HEAD`, "--numstat"];
            const log = tryGit(repoPath, ["log", `${baseRef}...HEAD`, "--pretty=%s"]);
            if (log?.trim())
                commitMessages = log.trim().split("\n").slice(0, 10);
        }
        else if (stagedStat) {
            diffSource = "staged";
            diffRange = "--cached";
            diffArgs = ["diff", "--cached", "-U10"];
            numstatArgs = ["diff", "--cached", "--numstat"];
        }
        else if (wtStat) {
            diffSource = "working-tree";
            diffRange = "HEAD (working tree)";
            diffArgs = ["diff", "-U10"];
            numstatArgs = ["diff", "--numstat"];
        }
        else {
            diffSource = "last-commit";
            diffRange = "HEAD~1..HEAD";
            const hasParent = tryGit(repoPath, ["rev-parse", "--verify", "HEAD~1"]) !== null;
            diffArgs = hasParent ? ["diff", "HEAD~1..HEAD", "-U10"] : ["show", "HEAD", "-U10", "--format="];
            numstatArgs = hasParent ? ["diff", "HEAD~1..HEAD", "--numstat"] : ["show", "HEAD", "--numstat", "--format="];
            const msg = tryGit(repoPath, ["log", "-1", "--pretty=%s", "HEAD"]);
            if (msg?.trim())
                commitMessages = [msg.trim()];
        }
    }
    const rawNumstat = tryGit(repoPath, numstatArgs) ?? "";
    const rawDiff = tryGit(repoPath, diffArgs) ?? "";
    const nameStatusArgs = numstatArgs.map((arg) => (arg === "--numstat" ? "--name-status" : arg));
    const rawNameStatus = tryGit(repoPath, nameStatusArgs) ?? "";
    const statusMap = parseNameStatus(rawNameStatus);
    const fileDiffMap = splitDiffByFile(rawDiff);
    const statEntries = parseNumstat(rawNumstat);
    const changedFiles = statEntries.map((entry) => {
        const normPath = entry.path.replace(/\\/g, "/");
        const fileDiff = fileDiffMap.get(entry.path) ?? "";
        const scored = scoreFileRisk(entry.path, entry.additions, entry.deletions, fileDiff, {
            highRiskPaths: cfg.highRiskPaths,
            ignorePaths: cfg.ignorePaths,
        });
        const status = statusMap.get(normPath);
        return {
            ...scored,
            ...(status ? { status } : {}),
            layer: classifyFileLayer(normPath),
        };
    });
    changedFiles.sort((a, b) => b.score - a.score || b.additions + b.deletions - (a.additions + a.deletions));
    const activeFiles = changedFiles.filter((f) => !f.ignored);
    const ignoredPathSet = new Set(changedFiles.filter((f) => f.ignored).map((f) => f.path));
    const { units: addedUnits, totalAddedUnits, truncated: truncatedAddedUnits, } = extractAddedUnits(fileDiffMap, ignoredPathSet);
    const topFiles = activeFiles.slice(0, maxFiles);
    const totalAdditions = changedFiles.reduce((sum, f) => sum + f.additions, 0);
    const totalDeletions = changedFiles.reduce((sum, f) => sum + f.deletions, 0);
    const totalChangedFiles = changedFiles.length;
    const truncatedChangedFiles = totalChangedFiles > maxChangedFiles;
    const riskLevel = computeOverallRisk(changedFiles);
    const totalChurn = totalAdditions + totalDeletions;
    const largeDiffWarning = totalChurn > 5000
        ? `Large diff detected (${totalAdditions} additions / ${totalDeletions} deletions across ${totalChangedFiles} files). Re-run with --last or --staged for sharper questions and lower token usage.`
        : undefined;
    const combinedTopDiff = topFiles
        .map((file) => fileDiffMap.get(file.path) ?? "")
        .filter(Boolean)
        .join("\n\n");
    const truncatedDiff = combinedTopDiff.length > maxDiffChars
        ? `${combinedTopDiff.slice(0, maxDiffChars)}\n\n... [truncated ${combinedTopDiff.length - maxDiffChars} chars]`
        : combinedTopDiff;
    const redacted = redactSecrets(truncatedDiff, cfg.redactTerms);
    const diffHash = createHash("sha256").update(rawDiff || rawNumstat || commitSha).digest("hex").slice(0, 12);
    const activeChurn = activeFiles.reduce((sum, f) => sum + f.additions + f.deletions, 0);
    let skippedLowRisk = false;
    let skipReason;
    if (changedFiles.length === 0) {
        skippedLowRisk = true;
        let hasUntracked = false;
        try {
            const statusOut = runGit(repoPath, ["status", "--porcelain"]);
            hasUntracked = statusOut.split(/\r?\n/).some((line) => line.startsWith("?? "));
        }
        catch {
            // Ignore status errors.
        }
        skipReason = hasUntracked
            ? "No tracked diff changes detected, but untracked files exist. Stage them with `git add` and re-run with `--staged`."
            : "No diff changes detected.";
    }
    else if (activeFiles.length === 0) {
        skippedLowRisk = true;
        skipReason = "Only ignored/non-code files changed.";
    }
    else if (riskLevel === "low" && activeChurn < cfg.minChurnToTrigger) {
        skippedLowRisk = true;
        skipReason = `Low-risk change under ${cfg.minChurnToTrigger} lines.`;
    }
    const effectiveFiles = activeFiles.filter((f) => !isGeneratedNoiseFile(f.path));
    const newFiles = effectiveFiles.filter((f) => f.status === "A").length;
    const modifiedFiles = effectiveFiles.filter((f) => f.status !== "A" && f.status !== "D").length;
    const effectiveAdditions = effectiveFiles.reduce((sum, f) => sum + f.additions, 0);
    const layerCount = new Set(effectiveFiles.map((f) => f.layer).filter(Boolean)).size;
    const highRiskFileCount = effectiveFiles.filter((f) => f.level === "high").length;
    const activeStacks = matchDiffStacks(repoPath, effectiveFiles, cfg.stacks, loadedConfig.remoteSkills);
    const budget = computeQuestionBudget(cfg, {
        totalAddedUnits,
        highRiskFileCount,
        newFiles,
        modifiedFiles,
        effectiveAdditions,
        layerCount,
    });
    const warning = largeDiffWarning ??
        (budget.isMegaCommit
            ? `Heavy commit (${effectiveFiles.length} effective files / ${effectiveAdditions} additions). Budget expanded to ${budget.recommendedQuestions} (${budget.tier} tier) — consider smaller commits or --per-commit for faster checks.`
            : undefined);
    const effectiveSkillLevel = resolveEffectiveSkillLevel(cfg, options.skillLevelOverride);
    return {
        project,
        repoPath,
        branch,
        commitSha,
        diffSource,
        diffRange,
        diffHash,
        riskLevel,
        totalAdditions,
        totalDeletions,
        totalChangedFiles,
        ...(truncatedChangedFiles ? { truncatedChangedFiles: true } : {}),
        changedFiles: truncatedChangedFiles ? changedFiles.slice(0, maxChangedFiles) : changedFiles,
        topFiles,
        addedUnits,
        totalAddedUnits,
        ...(truncatedAddedUnits ? { truncatedAddedUnits: true } : {}),
        commitMessages,
        diffPreview: redacted.text,
        redactionCount: redacted.count,
        skippedLowRisk,
        skipReason,
        ...(warning ? { warning } : {}),
        policy: {
            configSource: loadedConfig.source,
            ...(loadedConfig.extendsUrl ? { extendsUrl: loadedConfig.extendsUrl } : {}),
            ...(loadedConfig.lockedKeys && loadedConfig.lockedKeys.length > 0
                ? { lockedKeys: loadedConfig.lockedKeys }
                : {}),
            ...(loadedConfig.skillVersionHash ? { skillVersionHash: loadedConfig.skillVersionHash } : {}),
            ...(loadedConfig.remoteSkills && loadedConfig.remoteSkills.length > 0
                ? { remoteSkills: loadedConfig.remoteSkills }
                : {}),
            ...(activeStacks.length > 0 ? { activeStacks } : {}),
            scopeMode: cfg.scopeMode,
            ...(effectiveSkillLevel ? { skillLevel: effectiveSkillLevel } : {}),
            questionMode: cfg.questionMode,
            tier: budget.tier,
            recommendedQuestions: budget.recommendedQuestions,
            maxQuestions: budget.activeCap,
            questionPlan: budget.questionPlan,
            ...(budget.isMegaCommit ? { isMegaCommit: true } : {}),
            questionBreakdown: budget.questionBreakdown,
            skipAllowed: cfg.skipAllowed,
            minChurnToTrigger: cfg.minChurnToTrigger,
            syncTargets: Object.keys(resolveEffectiveSyncTargets(cfg)),
        },
    };
}
export function scanRepositoryPerCommit(options) {
    const repoPath = getGitRoot(options.repoPath);
    const loadedConfig = options.preloadedConfig ?? loadRepoConfig(repoPath);
    const cfg = loadedConfig.config;
    const project = getProjectName(repoPath, cfg.project);
    const branch = tryGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() || "DETACHED";
    const maxCommits = cfg.maxCommitsPerScan;
    const requestedBase = options.baseBranch ?? cfg.baseBranch;
    const baseRef = detectBaseRef(repoPath, requestedBase);
    let range = `HEAD~${maxCommits}..HEAD`;
    let logOutput = "";
    if (baseRef && branch !== baseRef && branch !== baseRef.replace(/^origin\//, "")) {
        const branchCommits = tryGit(repoPath, [
            "log",
            "--reverse",
            "--pretty=%H",
            `${baseRef}..HEAD`,
        ])?.trim();
        if (branchCommits) {
            range = `${baseRef}..HEAD`;
            logOutput = branchCommits;
        }
    }
    if (!logOutput) {
        const tracking = tryGit(repoPath, ["rev-parse", "--verify", "--abbrev-ref", "@{u}"])?.trim();
        if (tracking) {
            const aheadCommits = tryGit(repoPath, [
                "log",
                "--reverse",
                "--pretty=%H",
                `${tracking}..HEAD`,
            ])?.trim();
            if (aheadCommits) {
                range = `${tracking}..HEAD`;
                logOutput = aheadCommits;
            }
        }
    }
    if (!logOutput) {
        logOutput =
            tryGit(repoPath, ["log", "--reverse", "-n", String(maxCommits), "--pretty=%H", "HEAD"])?.trim() ?? "";
        range = `last ${maxCommits} commit(s)`;
    }
    const allShas = logOutput ? logOutput.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    const truncatedCommits = allShas.length > maxCommits;
    const shas = truncatedCommits ? allShas.slice(-maxCommits) : allShas;
    let skippedLowRiskCount = 0;
    let alreadyAnsweredCount = 0;
    const pendingCommits = [];
    for (const sha of shas) {
        const commitScan = scanRepository({
            repoPath,
            commit: sha,
            maxFiles: options.maxFiles,
            maxDiffChars: options.maxDiffChars,
            preloadedConfig: loadedConfig,
            skillLevelOverride: options.skillLevelOverride,
        });
        if (commitScan.skippedLowRisk) {
            skippedLowRiskCount += 1;
            continue;
        }
        if (!options.force) {
            const cached = findSessionByDiffHash(commitScan.project, commitScan.repoPath, commitScan.diffHash, options.outDir);
            if (cached) {
                alreadyAnsweredCount += 1;
                continue;
            }
        }
        pendingCommits.push(commitScan);
    }
    const highRiskFiles = pendingCommits.reduce((sum, c) => sum + c.changedFiles.filter((f) => !f.ignored && f.level === "high").length, 0);
    const totalUnits = pendingCommits.reduce((sum, c) => sum + c.totalAddedUnits, 0);
    const budget = computeQuestionBudget(cfg, totalUnits, highRiskFiles);
    const effectiveSkillLevel = resolveEffectiveSkillLevel(cfg, options.skillLevelOverride);
    return {
        mode: "per-commit",
        project,
        repoPath,
        branch,
        range,
        totalCommitsScanned: shas.length,
        skippedLowRiskCount,
        alreadyAnsweredCount,
        pendingCount: pendingCommits.length,
        ...(truncatedCommits ? { truncatedCommits: true } : {}),
        pendingCommits,
        policy: {
            configSource: loadedConfig.source,
            ...(loadedConfig.extendsUrl ? { extendsUrl: loadedConfig.extendsUrl } : {}),
            ...(loadedConfig.lockedKeys && loadedConfig.lockedKeys.length > 0
                ? { lockedKeys: loadedConfig.lockedKeys }
                : {}),
            scopeMode: "per-commit",
            ...(effectiveSkillLevel ? { skillLevel: effectiveSkillLevel } : {}),
            questionMode: cfg.questionMode,
            tier: budget.tier,
            recommendedQuestions: budget.recommendedQuestions,
            maxQuestions: budget.activeCap,
            questionPlan: budget.questionPlan,
            ...(budget.isMegaCommit ? { isMegaCommit: true } : {}),
            questionBreakdown: budget.questionBreakdown,
            skipAllowed: cfg.skipAllowed,
            minChurnToTrigger: cfg.minChurnToTrigger,
            syncTargets: Object.keys(resolveEffectiveSyncTargets(cfg)),
        },
    };
}
