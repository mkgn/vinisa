import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getPresetConfig } from "./presets.js";
export const CONFIG_FILE_NAME = ".vinisa.json";
export const CURRENT_SCHEMA_VERSION = 1;
const POLICY_CACHE_FILE = "vinisa-policy-cache.json";
const SKILLS_CACHE_DIR = "vinisa-skills";
export const DEFAULT_ADAPTIVE_QUESTIONS = {
    base: 2,
    perNewUnits: 3,
    perHighRiskFile: 1,
    min: 1,
};
export const DEFAULT_CONFIG = {
    scopeMode: "branch",
    maxCommitsPerScan: 10,
    questionMode: "fixed",
    maxQuestions: 2,
    adaptiveQuestions: { ...DEFAULT_ADAPTIVE_QUESTIONS },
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
const VALID_SYNC_TYPES = new Set(["local", "jsonl", "http", "github-issue"]);
const VALID_PAYLOAD_FORMATS = new Set(["nested", "flat"]);
const VALID_RISKS = new Set(["low", "medium", "high"]);
const VALID_QUESTION_MODES = new Set(["fixed", "adaptive"]);
const VALID_SCOPE_MODES = new Set(["branch", "per-commit"]);
export const VALID_SKILL_LEVELS = new Set(["intern", "junior", "mid", "senior"]);
function clampInt(value, fallback, min, max) {
    if (typeof value !== "number" || !Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
}
function toStringArray(value) {
    if (!Array.isArray(value))
        return [];
    return value.filter((item) => typeof item === "string" && item.trim().length > 0);
}
export function isAllowedRemoteUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "https:")
            return true;
        if (parsed.protocol === "http:" &&
            (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
            return true;
        }
        return false;
    }
    catch {
        return false;
    }
}
function parseSyncConfig(raw) {
    if (!raw || typeof raw !== "object")
        return undefined;
    const obj = raw;
    const typeRaw = typeof obj.type === "string" ? obj.type.trim() : "local";
    if (!VALID_SYNC_TYPES.has(typeRaw))
        return undefined;
    const labels = toStringArray(obj.labels);
    const minRiskRaw = typeof obj.minRiskToSync === "string" ? obj.minRiskToSync.trim().toLowerCase() : undefined;
    const payloadFormatRaw = typeof obj.payloadFormat === "string" ? obj.payloadFormat.trim().toLowerCase() : undefined;
    return {
        type: typeRaw,
        ...(payloadFormatRaw && VALID_PAYLOAD_FORMATS.has(payloadFormatRaw)
            ? { payloadFormat: payloadFormatRaw }
            : {}),
        ...(typeof obj.endpoint === "string" && obj.endpoint.trim() ? { endpoint: obj.endpoint.trim() } : {}),
        ...(typeof obj.tokenEnv === "string" && obj.tokenEnv.trim() ? { tokenEnv: obj.tokenEnv.trim() } : {}),
        ...(typeof obj.jsonlPath === "string" && obj.jsonlPath.trim() ? { jsonlPath: obj.jsonlPath.trim() } : {}),
        ...(typeof obj.repo === "string" && obj.repo.trim() ? { repo: obj.repo.trim() } : {}),
        ...(typeof obj.tabName === "string" && obj.tabName.trim() ? { tabName: obj.tabName.trim() } : {}),
        ...(labels.length > 0 ? { labels } : {}),
        ...(minRiskRaw && VALID_RISKS.has(minRiskRaw) ? { minRiskToSync: minRiskRaw } : {}),
        timeoutMs: clampInt(obj.timeoutMs, 3000, 500, 30000),
    };
}
function parseSyncTargets(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return undefined;
    const obj = raw;
    const targets = {};
    for (const [key, val] of Object.entries(obj)) {
        const cleanKey = key.trim();
        if (!cleanKey)
            continue;
        const parsed = parseSyncConfig(val);
        if (parsed)
            targets[cleanKey] = parsed;
    }
    return Object.keys(targets).length > 0 ? targets : undefined;
}
function parseChurnTiers(raw, fallback) {
    if (!Array.isArray(raw))
        return fallback ? [...fallback] : undefined;
    const nums = raw
        .filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0)
        .map((v) => Math.round(v))
        .sort((a, b) => a - b);
    return nums.length > 0 ? nums : fallback ? [...fallback] : undefined;
}
function parseAdaptiveConfig(raw, fallback = DEFAULT_ADAPTIVE_QUESTIONS) {
    if (!raw || typeof raw !== "object")
        return { ...fallback };
    const obj = raw;
    const churnTiers = parseChurnTiers(obj.churnTiers, fallback.churnTiers);
    return {
        base: clampInt(obj.base, fallback.base, 1, 20),
        perNewUnits: clampInt(obj.perNewUnits, fallback.perNewUnits, 1, 50),
        perHighRiskFile: clampInt(obj.perHighRiskFile, fallback.perHighRiskFile, 0, 10),
        min: clampInt(obj.min, fallback.min, 1, 20),
        ...(obj.perNewFiles !== undefined || fallback.perNewFiles !== undefined
            ? { perNewFiles: clampInt(obj.perNewFiles, fallback.perNewFiles ?? 3, 1, 50) }
            : {}),
        ...(obj.perModifiedFiles !== undefined || fallback.perModifiedFiles !== undefined
            ? { perModifiedFiles: clampInt(obj.perModifiedFiles, fallback.perModifiedFiles ?? 8, 1, 100) }
            : {}),
        ...(churnTiers ? { churnTiers } : {}),
        ...(obj.layerSpreadMax !== undefined || fallback.layerSpreadMax !== undefined
            ? { layerSpreadMax: clampInt(obj.layerSpreadMax, fallback.layerSpreadMax ?? 3, 0, 10) }
            : {}),
        ...(obj.softMax !== undefined || fallback.softMax !== undefined
            ? { softMax: clampInt(obj.softMax, fallback.softMax ?? 8, 1, 30) }
            : {}),
        ...(obj.hardMax !== undefined || fallback.hardMax !== undefined
            ? { hardMax: clampInt(obj.hardMax, fallback.hardMax ?? 14, 1, 30) }
            : {}),
        ...(obj.megaCommitFiles !== undefined || fallback.megaCommitFiles !== undefined
            ? { megaCommitFiles: clampInt(obj.megaCommitFiles, fallback.megaCommitFiles ?? 15, 2, 200) }
            : {}),
        ...(obj.megaCommitChurn !== undefined || fallback.megaCommitChurn !== undefined
            ? { megaCommitChurn: clampInt(obj.megaCommitChurn, fallback.megaCommitChurn ?? 800, 50, 20000) }
            : {}),
    };
}
export function parseConfigObject(parsed, baseConfig = DEFAULT_CONFIG) {
    const modeRaw = typeof parsed.questionMode === "string"
        ? parsed.questionMode.trim().toLowerCase()
        : baseConfig.questionMode;
    const questionMode = VALID_QUESTION_MODES.has(modeRaw)
        ? modeRaw
        : baseConfig.questionMode;
    const scopeRaw = typeof parsed.scopeMode === "string"
        ? parsed.scopeMode.trim().toLowerCase()
        : baseConfig.scopeMode;
    const scopeMode = VALID_SCOPE_MODES.has(scopeRaw)
        ? scopeRaw
        : baseConfig.scopeMode;
    const skillRaw = typeof parsed.skillLevel === "string"
        ? parsed.skillLevel.trim().toLowerCase()
        : baseConfig.skillLevel;
    const skillLevel = skillRaw && VALID_SKILL_LEVELS.has(skillRaw)
        ? skillRaw
        : undefined;
    const defaultMax = parsed.questionMode !== undefined && parsed.maxQuestions === undefined
        ? questionMode === "adaptive"
            ? 8
            : 2
        : baseConfig.maxQuestions;
    const adaptiveQuestions = parseAdaptiveConfig(parsed.adaptiveQuestions, baseConfig.adaptiveQuestions);
    let legacySyncTarget;
    if (parsed.sync !== undefined && parsed.syncTargets === undefined) {
        console.error('Warning: Deprecated top-level "sync" key in .vinisa.json detected. Auto-mapped to "syncTargets.default" — run "vinisa upgrade" to migrate.');
        const parsedLegacy = parseSyncTargets({ default: parsed.sync });
        if (parsedLegacy && Object.keys(parsedLegacy).length > 0) {
            legacySyncTarget = parsedLegacy;
        }
    }
    const localTargets = parsed.syncTargets !== undefined ? parseSyncTargets(parsed.syncTargets) : legacySyncTarget;
    const schemaVersionRaw = typeof parsed.schemaVersion === "number" && Number.isFinite(parsed.schemaVersion)
        ? Math.round(parsed.schemaVersion)
        : baseConfig.schemaVersion;
    const mergedTargets = baseConfig.syncTargets || localTargets
        ? { ...(baseConfig.syncTargets ?? {}), ...(localTargets ?? {}) }
        : undefined;
    const extendsRaw = typeof parsed.extends === "string" ? parsed.extends.trim() : undefined;
    const projectRaw = typeof parsed.project === "string" && parsed.project.trim() ? parsed.project.trim() : undefined;
    return {
        ...(schemaVersionRaw !== undefined ? { schemaVersion: schemaVersionRaw } : {}),
        ...(extendsRaw ? { extends: extendsRaw } : baseConfig.extends ? { extends: baseConfig.extends } : {}),
        ...(parsed.policyCacheTtlSec !== undefined
            ? { policyCacheTtlSec: clampInt(parsed.policyCacheTtlSec, 3600, 60, 86400) }
            : baseConfig.policyCacheTtlSec !== undefined
                ? { policyCacheTtlSec: baseConfig.policyCacheTtlSec }
                : {}),
        ...(projectRaw ? { project: projectRaw } : baseConfig.project ? { project: baseConfig.project } : {}),
        ...(typeof parsed.baseBranch === "string" && parsed.baseBranch.trim()
            ? { baseBranch: parsed.baseBranch.trim() }
            : baseConfig.baseBranch
                ? { baseBranch: baseConfig.baseBranch }
                : {}),
        scopeMode,
        maxCommitsPerScan: clampInt(parsed.maxCommitsPerScan, baseConfig.maxCommitsPerScan, 1, 50),
        ...(skillLevel ? { skillLevel } : {}),
        questionMode,
        maxQuestions: clampInt(parsed.maxQuestions, defaultMax, 1, 30),
        adaptiveQuestions,
        maxFiles: clampInt(parsed.maxFiles, baseConfig.maxFiles, 1, 15),
        maxChangedFiles: clampInt(parsed.maxChangedFiles, baseConfig.maxChangedFiles, 5, 200),
        maxDiffChars: clampInt(parsed.maxDiffChars, baseConfig.maxDiffChars, 1000, 100000),
        minChurnToTrigger: clampInt(parsed.minChurnToTrigger, baseConfig.minChurnToTrigger, 0, 1000),
        highRiskPaths: parsed.highRiskPaths !== undefined ? toStringArray(parsed.highRiskPaths) : [...baseConfig.highRiskPaths],
        ignorePaths: parsed.ignorePaths !== undefined ? toStringArray(parsed.ignorePaths) : [...baseConfig.ignorePaths],
        redactTerms: parsed.redactTerms !== undefined ? toStringArray(parsed.redactTerms) : [...baseConfig.redactTerms],
        allowedSyncRepos: parsed.allowedSyncRepos !== undefined ? toStringArray(parsed.allowedSyncRepos) : [...baseConfig.allowedSyncRepos],
        skipAllowed: typeof parsed.skipAllowed === "boolean" ? parsed.skipAllowed : baseConfig.skipAllowed,
        ...(parsed.stacks !== undefined
            ? { stacks: toStringArray(parsed.stacks) }
            : baseConfig.stacks
                ? { stacks: [...baseConfig.stacks] }
                : {}),
        ...(mergedTargets && Object.keys(mergedTargets).length > 0 ? { syncTargets: mergedTargets } : {}),
    };
}
function buildQuestionPlan(tier, count) {
    if (tier === "small" || count <= 2) {
        return { architecture: 0, riskDeepDive: count, spotCheck: 0 };
    }
    if (tier === "medium") {
        const architecture = Math.max(1, Math.round(count * 0.3));
        return {
            architecture,
            riskDeepDive: Math.max(1, count - architecture),
            spotCheck: 0,
        };
    }
    const architecture = Math.max(1, Math.round(count * 0.25));
    const spotCheck = Math.max(1, Math.round(count * 0.3));
    const riskDeepDive = Math.max(1, count - architecture - spotCheck);
    return { architecture, riskDeepDive, spotCheck };
}
export function computeQuestionBudget(config, totalAddedUnitsOrMetrics, highRiskFileCountArg = 0) {
    if (config.questionMode === "fixed") {
        const count = config.maxQuestions;
        const tier = count <= 4 ? "small" : count <= 8 ? "medium" : "heavy";
        return {
            recommendedQuestions: count,
            activeCap: count,
            tier,
            questionPlan: buildQuestionPlan(tier, count),
            isMegaCommit: false,
            questionBreakdown: `fixed max ${count}`,
        };
    }
    const metrics = typeof totalAddedUnitsOrMetrics === "number"
        ? {
            totalAddedUnits: totalAddedUnitsOrMetrics,
            highRiskFileCount: highRiskFileCountArg,
        }
        : totalAddedUnitsOrMetrics;
    const hasExtendedMetrics = typeof totalAddedUnitsOrMetrics !== "number";
    const a = config.adaptiveQuestions;
    const newFiles = Math.max(0, metrics.newFiles ?? 0);
    const modifiedFiles = Math.max(0, metrics.modifiedFiles ?? 0);
    const effectiveFiles = newFiles + modifiedFiles;
    const effectiveAdditions = Math.max(0, metrics.effectiveAdditions ?? 0);
    const layerCount = Math.max(0, metrics.layerCount ?? 0);
    const perNewFiles = a.perNewFiles ?? 3;
    const perModifiedFiles = a.perModifiedFiles ?? 8;
    const churnTiers = a.churnTiers ?? [200, 600, 1500];
    const layerSpreadMax = a.layerSpreadMax ?? 3;
    const softMax = a.softMax ?? config.maxQuestions;
    const hardMax = a.hardMax ?? (hasExtendedMetrics ? Math.max(softMax, 14) : softMax);
    const megaCommitFiles = a.megaCommitFiles ?? 15;
    const megaCommitChurn = a.megaCommitChurn ?? 800;
    const fromUnits = Math.floor(Math.max(0, metrics.totalAddedUnits) / a.perNewUnits);
    const fromNewFiles = hasExtendedMetrics ? Math.floor(newFiles / perNewFiles) : 0;
    const fromModifiedFiles = hasExtendedMetrics ? Math.floor(modifiedFiles / perModifiedFiles) : 0;
    const fromChurn = hasExtendedMetrics
        ? churnTiers.filter((threshold) => effectiveAdditions > threshold).length
        : 0;
    const fromLayers = hasExtendedMetrics
        ? Math.min(layerSpreadMax, Math.max(0, layerCount - 1))
        : 0;
    const extraHighRiskFiles = Math.max(0, metrics.highRiskFileCount - 1);
    const fromRisk = extraHighRiskFiles * a.perHighRiskFile;
    const isMegaCommit = hasExtendedMetrics &&
        (effectiveFiles >= megaCommitFiles || effectiveAdditions >= megaCommitChurn);
    const activeCap = isMegaCommit ? Math.max(softMax, hardMax) : softMax;
    const raw = a.base + fromUnits + fromNewFiles + fromModifiedFiles + fromChurn + fromLayers + fromRisk;
    const recommendedQuestions = Math.min(activeCap, Math.max(a.min, raw));
    const tier = isMegaCommit || recommendedQuestions >= 9
        ? "heavy"
        : recommendedQuestions <= 4 && (!hasExtendedMetrics || effectiveFiles <= 4)
            ? "small"
            : "medium";
    const parts = [`base ${a.base}`];
    if (fromNewFiles > 0)
        parts.push(`+${fromNewFiles} (${newFiles} new files)`);
    if (fromModifiedFiles > 0)
        parts.push(`+${fromModifiedFiles} (${modifiedFiles} modified files)`);
    if (fromUnits > 0)
        parts.push(`+${fromUnits} (${metrics.totalAddedUnits} added units)`);
    if (fromChurn > 0)
        parts.push(`+${fromChurn} (${effectiveAdditions} LOC)`);
    if (fromLayers > 0)
        parts.push(`+${fromLayers} (${layerCount} layers)`);
    if (fromRisk > 0)
        parts.push(`+${fromRisk} (${metrics.highRiskFileCount} high-risk files)`);
    if (isMegaCommit && activeCap > softMax) {
        parts.push(`expanded cap ${softMax}->${activeCap} (heavy commit)`);
    }
    if (raw > activeCap)
        parts.push(`capped at max ${activeCap}`);
    return {
        recommendedQuestions,
        activeCap,
        tier,
        questionPlan: buildQuestionPlan(tier, recommendedQuestions),
        isMegaCommit,
        questionBreakdown: parts.join(" "),
    };
}
export function resolveEffectiveSyncTargets(config) {
    const baseTargets = {};
    for (const [id, cfg] of Object.entries(config.syncTargets ?? {})) {
        const upperId = id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
        const envTargetUrl = process.env[`VINISA_SYNC_URL_${upperId}`]?.trim();
        const envTargetTokenName = `VINISA_SYNC_TOKEN_${upperId}`;
        const tokenEnv = cfg.tokenEnv ?? (process.env[envTargetTokenName]?.trim() ? envTargetTokenName : undefined);
        baseTargets[id] = {
            ...cfg,
            ...(envTargetUrl ? { endpoint: envTargetUrl } : {}),
            ...(tokenEnv ? { tokenEnv } : {}),
        };
    }
    const globalUrl = process.env.VINISA_SYNC_URL?.trim();
    if (globalUrl) {
        const httpKeys = Object.entries(baseTargets)
            .filter(([, cfg]) => cfg.type === "http")
            .map(([id]) => id);
        if (httpKeys.length === 1) {
            const onlyKey = httpKeys[0];
            baseTargets[onlyKey] = {
                ...baseTargets[onlyKey],
                endpoint: globalUrl,
                tokenEnv: baseTargets[onlyKey].tokenEnv ?? "VINISA_SYNC_TOKEN",
            };
        }
        else if (httpKeys.length === 0) {
            baseTargets.default = {
                type: "http",
                endpoint: globalUrl,
                tokenEnv: "VINISA_SYNC_TOKEN",
                timeoutMs: 3000,
            };
        }
    }
    return baseTargets;
}
export function resolveEffectiveSkillLevel(config, cliOverride) {
    if (cliOverride)
        return cliOverride;
    const envRaw = process.env.VINISA_SKILL_LEVEL?.trim().toLowerCase();
    if (envRaw && VALID_SKILL_LEVELS.has(envRaw)) {
        return envRaw;
    }
    return config.skillLevel;
}
export function loadRepoConfig(repoPath, presetOverride) {
    if (presetOverride) {
        return {
            config: getPresetConfig(presetOverride),
            source: "preset",
        };
    }
    const configPath = path.join(repoPath, CONFIG_FILE_NAME);
    if (!fs.existsSync(configPath)) {
        return {
            config: {
                ...DEFAULT_CONFIG,
                adaptiveQuestions: { ...DEFAULT_ADAPTIVE_QUESTIONS },
            },
            source: "default",
        };
    }
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    }
    catch (err) {
        throw new Error(`Invalid ${CONFIG_FILE_NAME} in ${repoPath}: ${err.message}`);
    }
    return {
        config: parseConfigObject(parsed, DEFAULT_CONFIG),
        source: ".vinisa.json",
        path: configPath,
    };
}
function getGitPath(repoPath, name) {
    try {
        const out = execFileSync("git", ["-C", repoPath, "rev-parse", "--git-path", name], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (out) {
            return path.isAbsolute(out) ? out : path.resolve(repoPath, out);
        }
    }
    catch {
        // Fallback when git is unavailable.
    }
    const gitDir = path.join(repoPath, ".git");
    if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory())
        return null;
    return path.join(gitDir, name);
}
function getCachePath(repoPath) {
    return getGitPath(repoPath, POLICY_CACHE_FILE);
}
function sanitizeSkillId(raw) {
    return raw
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "skill";
}
function parseRemoteSkillOverrides(raw) {
    if (!Array.isArray(raw))
        return [];
    const results = [];
    for (const item of raw) {
        if (!item || typeof item !== "object")
            continue;
        const obj = item;
        if (typeof obj.id !== "string" || !obj.id.trim())
            continue;
        if (typeof obj.content !== "string" || !obj.content.trim())
            continue;
        results.push({
            id: obj.id.trim(),
            content: obj.content,
            ...(typeof obj.versionHash === "string" && obj.versionHash.trim()
                ? { versionHash: obj.versionHash.trim() }
                : {}),
        });
    }
    return results;
}
function cacheRemoteSkills(repoPath, overrides, policyVersionHash) {
    if (overrides.length === 0)
        return [];
    const dir = getGitPath(repoPath, SKILLS_CACHE_DIR);
    if (!dir)
        return [];
    try {
        fs.mkdirSync(dir, { recursive: true });
        const cachedRefs = [];
        for (const skill of overrides) {
            const safeId = sanitizeSkillId(skill.id);
            const filePath = path.join(dir, `${safeId}.md`);
            fs.writeFileSync(filePath, skill.content, "utf8");
            const versionHash = skill.versionHash ?? policyVersionHash;
            cachedRefs.push({
                id: skill.id,
                path: filePath,
                ...(versionHash ? { versionHash } : {}),
            });
        }
        return cachedRefs;
    }
    catch {
        return [];
    }
}
function readPolicyCache(cachePath, url) {
    if (!cachePath || !fs.existsSync(cachePath))
        return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
        if (parsed && parsed.url === url && typeof parsed.fetchedAt === "number" && parsed.policy && typeof parsed.policy === "object") {
            return parsed;
        }
    }
    catch {
        // Ignore corrupted cache.
    }
    return null;
}
function writePolicyCache(cachePath, entry) {
    if (!cachePath)
        return;
    try {
        fs.writeFileSync(cachePath, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
    }
    catch {
        // Cache write failure is non-fatal.
    }
}
export async function loadRepoConfigWithExtends(repoPath, presetOverride) {
    if (presetOverride) {
        return loadRepoConfig(repoPath, presetOverride);
    }
    const localLoaded = loadRepoConfig(repoPath);
    const extendsUrl = localLoaded.config.extends;
    if (!extendsUrl || !isAllowedRemoteUrl(extendsUrl)) {
        return localLoaded;
    }
    const configPath = path.join(repoPath, CONFIG_FILE_NAME);
    const rawLocal = fs.existsSync(configPath)
        ? JSON.parse(fs.readFileSync(configPath, "utf8"))
        : {};
    const ttlMs = (localLoaded.config.policyCacheTtlSec ?? 3600) * 1000;
    const cachePath = getCachePath(repoPath);
    const cached = readPolicyCache(cachePath, extendsUrl);
    let remoteRaw = null;
    let usedStaleCache = false;
    if (cached && Date.now() - cached.fetchedAt < ttlMs) {
        remoteRaw = cached.policy;
    }
    else {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1500);
        const headers = { accept: "application/json" };
        // Scoped auth only: never leak GITHUB_TOKEN / GH_TOKEN to arbitrary HQ endpoints.
        const token = process.env.VINISA_HQ_TOKEN?.trim() || process.env.VINISA_SYNC_TOKEN?.trim();
        if (token) {
            headers.authorization = `Bearer ${token}`;
        }
        if (cached?.etag) {
            headers["if-none-match"] = cached.etag;
        }
        try {
            const res = await fetch(extendsUrl, { headers, signal: controller.signal });
            if (res.status === 304 && cached) {
                remoteRaw = cached.policy;
                const etag = res.headers.get("etag") ?? cached.etag;
                writePolicyCache(cachePath, {
                    url: extendsUrl,
                    fetchedAt: Date.now(),
                    ...(etag ? { etag } : {}),
                    policy: cached.policy,
                });
            }
            else if (res.ok) {
                const data = (await res.json());
                if (data && typeof data === "object" && !Array.isArray(data)) {
                    remoteRaw = data;
                    const etag = res.headers.get("etag")?.trim() || undefined;
                    writePolicyCache(cachePath, {
                        url: extendsUrl,
                        fetchedAt: Date.now(),
                        ...(etag ? { etag } : {}),
                        policy: remoteRaw,
                    });
                }
            }
        }
        catch {
            // Offline fallback to stale cache or local config.
        }
        finally {
            clearTimeout(timeout);
        }
        if (!remoteRaw && cached) {
            remoteRaw = cached.policy;
            usedStaleCache = true;
        }
    }
    if (!remoteRaw) {
        return localLoaded;
    }
    // Never allow chained remote extends (prevents redirect loops / SSRF chains).
    const safeRemote = { ...remoteRaw };
    delete safeRemote.extends;
    const skillVersionHash = typeof safeRemote.skillVersionHash === "string" && safeRemote.skillVersionHash.trim()
        ? safeRemote.skillVersionHash.trim()
        : undefined;
    const skillOverrides = parseRemoteSkillOverrides(safeRemote.skillOverrides);
    const remoteSkills = cacheRemoteSkills(repoPath, skillOverrides, skillVersionHash);
    // FR-2 + HQ readiness: Org lockedKeys cannot be overridden by repo-level .vinisa.json.
    // Supports whole-object "syncTargets" lock (remote targets replace local) and "syncTargets.<id>".
    const lockedKeys = toStringArray(safeRemote.lockedKeys);
    const lockAllSyncTargets = lockedKeys.includes("syncTargets");
    const filteredLocal = { ...rawLocal };
    for (const key of lockedKeys) {
        if (key === "syncTargets") {
            delete filteredLocal.syncTargets;
            delete filteredLocal.sync;
            continue;
        }
        if (key.startsWith("syncTargets.")) {
            const targetId = key.slice("syncTargets.".length);
            if (filteredLocal.syncTargets && typeof filteredLocal.syncTargets === "object") {
                const localMap = { ...filteredLocal.syncTargets };
                delete localMap[targetId];
                filteredLocal.syncTargets = localMap;
            }
            continue;
        }
        if (key in safeRemote) {
            delete filteredLocal[key];
        }
    }
    const remoteParsed = parseConfigObject(safeRemote, DEFAULT_CONFIG);
    const merged = parseConfigObject(filteredLocal, remoteParsed);
    if (lockAllSyncTargets) {
        merged.syncTargets = remoteParsed.syncTargets ? { ...remoteParsed.syncTargets } : undefined;
    }
    if (lockedKeys.length > 0) {
        merged.lockedKeys = lockedKeys;
    }
    return {
        config: merged,
        source: usedStaleCache ? "remote-cached" : "remote+local",
        path: localLoaded.path,
        extendsUrl,
        ...(lockedKeys.length > 0 ? { lockedKeys } : {}),
        ...(skillVersionHash ? { skillVersionHash } : {}),
        ...(remoteSkills.length > 0 ? { remoteSkills } : {}),
    };
}
