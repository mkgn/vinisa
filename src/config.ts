import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getPresetConfig } from "./presets.js";
import type {
  AdaptiveQuestionsConfig,
  CachedSkillRef,
  ConfigSource,
  PresetName,
  QuestionMode,
  QuestionPlan,
  QuestionTier,
  ReceiptConfig,
  RemoteSkillOverride,
  ScopeMode,
  SkillLevel,
  SyncConfig,
  SyncType,
} from "./types.js";

export const CONFIG_FILE_NAME = ".vinisa.json";
export const CURRENT_SCHEMA_VERSION = 1;
const POLICY_CACHE_FILE = "vinisa-policy-cache.json";
const SKILLS_CACHE_DIR = "vinisa-skills";

export const DEFAULT_ADAPTIVE_QUESTIONS: AdaptiveQuestionsConfig = {
  base: 2,
  perNewUnits: 3,
  perHighRiskFile: 1,
  min: 1,
};

export const DEFAULT_CONFIG: ReceiptConfig = {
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

const VALID_SYNC_TYPES = new Set<SyncType>(["local", "jsonl", "http", "github-issue"]);
const VALID_PAYLOAD_FORMATS = new Set(["nested", "flat"]);
const VALID_RISKS = new Set(["low", "medium", "high"]);
const VALID_QUESTION_MODES = new Set<QuestionMode>(["fixed", "adaptive"]);
const VALID_SCOPE_MODES = new Set<ScopeMode>(["branch", "per-commit"]);
export const VALID_SKILL_LEVELS = new Set<SkillLevel>(["intern", "junior", "mid", "senior"]);

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export function isAllowedRemoteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function parseSyncConfig(raw: unknown): SyncConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const typeRaw = typeof obj.type === "string" ? obj.type.trim() : "local";
  if (!VALID_SYNC_TYPES.has(typeRaw as SyncType)) return undefined;

  const labels = toStringArray(obj.labels);
  const minRiskRaw = typeof obj.minRiskToSync === "string" ? obj.minRiskToSync.trim().toLowerCase() : undefined;
  const payloadFormatRaw = typeof obj.payloadFormat === "string" ? obj.payloadFormat.trim().toLowerCase() : undefined;

  return {
    type: typeRaw as SyncType,
    ...(payloadFormatRaw && VALID_PAYLOAD_FORMATS.has(payloadFormatRaw)
      ? { payloadFormat: payloadFormatRaw as SyncConfig["payloadFormat"] }
      : {}),
    ...(typeof obj.endpoint === "string" && obj.endpoint.trim() ? { endpoint: obj.endpoint.trim() } : {}),
    ...(typeof obj.tokenEnv === "string" && obj.tokenEnv.trim() ? { tokenEnv: obj.tokenEnv.trim() } : {}),
    ...(typeof obj.jsonlPath === "string" && obj.jsonlPath.trim() ? { jsonlPath: obj.jsonlPath.trim() } : {}),
    ...(typeof obj.repo === "string" && obj.repo.trim() ? { repo: obj.repo.trim() } : {}),
    ...(typeof obj.tabName === "string" && obj.tabName.trim() ? { tabName: obj.tabName.trim() } : {}),
    ...(labels.length > 0 ? { labels } : {}),
    ...(minRiskRaw && VALID_RISKS.has(minRiskRaw) ? { minRiskToSync: minRiskRaw as SyncConfig["minRiskToSync"] } : {}),
    timeoutMs: clampInt(obj.timeoutMs, 3000, 500, 30000),
  };
}

function parseSyncTargets(raw: unknown): Record<string, SyncConfig> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const targets: Record<string, SyncConfig> = {};
  for (const [key, val] of Object.entries(obj)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    const parsed = parseSyncConfig(val);
    if (parsed) targets[cleanKey] = parsed;
  }
  return Object.keys(targets).length > 0 ? targets : undefined;
}

function parseChurnTiers(raw: unknown, fallback?: number[]): number[] | undefined {
  if (!Array.isArray(raw)) return fallback ? [...fallback] : undefined;
  const nums = raw
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)
    .map((v) => Math.round(v))
    .sort((a, b) => a - b);
  return nums.length > 0 ? nums : fallback ? [...fallback] : undefined;
}

function parseAdaptiveConfig(
  raw: unknown,
  fallback: AdaptiveQuestionsConfig = DEFAULT_ADAPTIVE_QUESTIONS
): AdaptiveQuestionsConfig {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const obj = raw as Record<string, unknown>;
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

export function parseConfigObject(
  parsed: Record<string, unknown>,
  baseConfig: ReceiptConfig = DEFAULT_CONFIG
): ReceiptConfig {
  const modeRaw =
    typeof parsed.questionMode === "string"
      ? parsed.questionMode.trim().toLowerCase()
      : baseConfig.questionMode;
  const questionMode: QuestionMode = VALID_QUESTION_MODES.has(modeRaw as QuestionMode)
    ? (modeRaw as QuestionMode)
    : baseConfig.questionMode;

  const scopeRaw =
    typeof parsed.scopeMode === "string"
      ? parsed.scopeMode.trim().toLowerCase()
      : baseConfig.scopeMode;
  const scopeMode: ScopeMode = VALID_SCOPE_MODES.has(scopeRaw as ScopeMode)
    ? (scopeRaw as ScopeMode)
    : baseConfig.scopeMode;

  const skillRaw =
    typeof parsed.skillLevel === "string"
      ? parsed.skillLevel.trim().toLowerCase()
      : baseConfig.skillLevel;
  const skillLevel =
    skillRaw && VALID_SKILL_LEVELS.has(skillRaw as SkillLevel)
      ? (skillRaw as SkillLevel)
      : undefined;

  const defaultMax =
    parsed.questionMode !== undefined && parsed.maxQuestions === undefined
      ? questionMode === "adaptive"
        ? 8
        : 2
      : baseConfig.maxQuestions;

  const adaptiveQuestions = parseAdaptiveConfig(parsed.adaptiveQuestions, baseConfig.adaptiveQuestions);
  let legacySyncTarget: Record<string, SyncConfig> | undefined;
  if (parsed.sync !== undefined && parsed.syncTargets === undefined) {
    console.error(
      'Warning: Deprecated top-level "sync" key in .vinisa.json detected. Auto-mapped to "syncTargets.default" — run "vinisa upgrade" to migrate.'
    );
    const parsedLegacy = parseSyncTargets({ default: parsed.sync });
    if (parsedLegacy && Object.keys(parsedLegacy).length > 0) {
      legacySyncTarget = parsedLegacy;
    }
  }
  const localTargets =
    parsed.syncTargets !== undefined ? parseSyncTargets(parsed.syncTargets) : legacySyncTarget;
  const schemaVersionRaw =
    typeof parsed.schemaVersion === "number" && Number.isFinite(parsed.schemaVersion)
      ? Math.round(parsed.schemaVersion)
      : baseConfig.schemaVersion;
  const mergedTargets =
    baseConfig.syncTargets || localTargets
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

export interface QuestionBudgetMetrics {
  totalAddedUnits: number;
  highRiskFileCount: number;
  newFiles?: number;
  modifiedFiles?: number;
  effectiveAdditions?: number;
  layerCount?: number;
}

export interface QuestionBudgetResult {
  recommendedQuestions: number;
  activeCap: number;
  tier: QuestionTier;
  questionPlan: QuestionPlan;
  isMegaCommit: boolean;
  questionBreakdown: string;
}

function buildQuestionPlan(tier: QuestionTier, count: number): QuestionPlan {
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

export function computeQuestionBudget(
  config: ReceiptConfig,
  totalAddedUnitsOrMetrics: number | QuestionBudgetMetrics,
  highRiskFileCountArg = 0
): QuestionBudgetResult {
  if (config.questionMode === "fixed") {
    const count = config.maxQuestions;
    const tier: QuestionTier = count <= 4 ? "small" : count <= 8 ? "medium" : "heavy";
    return {
      recommendedQuestions: count,
      activeCap: count,
      tier,
      questionPlan: buildQuestionPlan(tier, count),
      isMegaCommit: false,
      questionBreakdown: `fixed max ${count}`,
    };
  }

  const metrics: QuestionBudgetMetrics =
    typeof totalAddedUnitsOrMetrics === "number"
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

  const isMegaCommit =
    hasExtendedMetrics &&
    (effectiveFiles >= megaCommitFiles || effectiveAdditions >= megaCommitChurn);
  const activeCap = isMegaCommit ? Math.max(softMax, hardMax) : softMax;

  const raw = a.base + fromUnits + fromNewFiles + fromModifiedFiles + fromChurn + fromLayers + fromRisk;
  const recommendedQuestions = Math.min(activeCap, Math.max(a.min, raw));

  const tier: QuestionTier = isMegaCommit || recommendedQuestions >= 9
    ? "heavy"
    : recommendedQuestions <= 4 && (!hasExtendedMetrics || effectiveFiles <= 4)
      ? "small"
      : "medium";

  const parts = [`base ${a.base}`];
  if (fromNewFiles > 0) parts.push(`+${fromNewFiles} (${newFiles} new files)`);
  if (fromModifiedFiles > 0) parts.push(`+${fromModifiedFiles} (${modifiedFiles} modified files)`);
  if (fromUnits > 0) parts.push(`+${fromUnits} (${metrics.totalAddedUnits} added units)`);
  if (fromChurn > 0) parts.push(`+${fromChurn} (${effectiveAdditions} LOC)`);
  if (fromLayers > 0) parts.push(`+${fromLayers} (${layerCount} layers)`);
  if (fromRisk > 0) parts.push(`+${fromRisk} (${metrics.highRiskFileCount} high-risk files)`);
  if (isMegaCommit && activeCap > softMax) {
    parts.push(`expanded cap ${softMax}->${activeCap} (heavy commit)`);
  }
  if (raw > activeCap) parts.push(`capped at max ${activeCap}`);

  return {
    recommendedQuestions,
    activeCap,
    tier,
    questionPlan: buildQuestionPlan(tier, recommendedQuestions),
    isMegaCommit,
    questionBreakdown: parts.join(" "),
  };
}

export function resolveEffectiveSyncTargets(config: ReceiptConfig): Record<string, SyncConfig> {
  const baseTargets: Record<string, SyncConfig> = {};
  for (const [id, cfg] of Object.entries(config.syncTargets ?? {})) {
    const upperId = id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
    const envTargetUrl = process.env[`VINISA_SYNC_URL_${upperId}`]?.trim();
    const envTargetTokenName = `VINISA_SYNC_TOKEN_${upperId}`;
    const tokenEnv =
      cfg.tokenEnv ?? (process.env[envTargetTokenName]?.trim() ? envTargetTokenName : undefined);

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
    } else if (httpKeys.length === 0) {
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

export function resolveEffectiveSkillLevel(
  config: ReceiptConfig,
  cliOverride?: SkillLevel
): SkillLevel | undefined {
  if (cliOverride) return cliOverride;
  const envRaw = process.env.VINISA_SKILL_LEVEL?.trim().toLowerCase();
  if (envRaw && VALID_SKILL_LEVELS.has(envRaw as SkillLevel)) {
    return envRaw as SkillLevel;
  }
  return config.skillLevel;
}

export interface LoadedConfig {
  config: ReceiptConfig;
  source: ConfigSource;
  path?: string;
  extendsUrl?: string;
  lockedKeys?: string[];
  skillVersionHash?: string;
  remoteSkills?: CachedSkillRef[];
}

export function loadRepoConfig(repoPath: string, presetOverride?: PresetName): LoadedConfig {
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

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Invalid ${CONFIG_FILE_NAME} in ${repoPath}: ${(err as Error).message}`);
  }

  return {
    config: parseConfigObject(parsed, DEFAULT_CONFIG),
    source: ".vinisa.json",
    path: configPath,
  };
}

interface PolicyCacheEntry {
  url: string;
  fetchedAt: number;
  etag?: string;
  policy: Record<string, unknown>;
}

function getGitPath(repoPath: string, name: string): string | null {
  try {
    const out = execFileSync("git", ["-C", repoPath, "rev-parse", "--git-path", name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) {
      return path.isAbsolute(out) ? out : path.resolve(repoPath, out);
    }
  } catch {
    // Fallback when git is unavailable.
  }
  const gitDir = path.join(repoPath, ".git");
  if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) return null;
  return path.join(gitDir, name);
}

function getCachePath(repoPath: string): string | null {
  return getGitPath(repoPath, POLICY_CACHE_FILE);
}

function sanitizeSkillId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "skill";
}

function parseRemoteSkillOverrides(raw: unknown): RemoteSkillOverride[] {
  if (!Array.isArray(raw)) return [];
  const results: RemoteSkillOverride[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "string" || !obj.id.trim()) continue;
    if (typeof obj.content !== "string" || !obj.content.trim()) continue;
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

function cacheRemoteSkills(
  repoPath: string,
  overrides: RemoteSkillOverride[],
  policyVersionHash?: string
): CachedSkillRef[] {
  if (overrides.length === 0) return [];
  const dir = getGitPath(repoPath, SKILLS_CACHE_DIR);
  if (!dir) return [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    const cachedRefs: CachedSkillRef[] = [];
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
  } catch {
    return [];
  }
}

function readPolicyCache(cachePath: string | null, url: string): PolicyCacheEntry | null {
  if (!cachePath || !fs.existsSync(cachePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as PolicyCacheEntry;
    if (parsed && parsed.url === url && typeof parsed.fetchedAt === "number" && parsed.policy && typeof parsed.policy === "object") {
      return parsed;
    }
  } catch {
    // Ignore corrupted cache.
  }
  return null;
}

function writePolicyCache(cachePath: string | null, entry: PolicyCacheEntry): void {
  if (!cachePath) return;
  try {
    fs.writeFileSync(cachePath, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
  } catch {
    // Cache write failure is non-fatal.
  }
}

export async function loadRepoConfigWithExtends(
  repoPath: string,
  presetOverride?: PresetName
): Promise<LoadedConfig> {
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
    ? (JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>)
    : {};

  const ttlMs = (localLoaded.config.policyCacheTtlSec ?? 3600) * 1000;
  const cachePath = getCachePath(repoPath);
  const cached = readPolicyCache(cachePath, extendsUrl);

  let remoteRaw: Record<string, unknown> | null = null;
  let usedStaleCache = false;
  if (cached && Date.now() - cached.fetchedAt < ttlMs) {
    remoteRaw = cached.policy;
  } else {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    const headers: Record<string, string> = { accept: "application/json" };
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
      } else if (res.ok) {
        const data = (await res.json()) as unknown;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          remoteRaw = data as Record<string, unknown>;
          const etag = res.headers.get("etag")?.trim() || undefined;
          writePolicyCache(cachePath, {
            url: extendsUrl,
            fetchedAt: Date.now(),
            ...(etag ? { etag } : {}),
            policy: remoteRaw,
          });
        }
      }
    } catch {
      // Offline fallback to stale cache or local config.
    } finally {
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

  const skillVersionHash =
    typeof safeRemote.skillVersionHash === "string" && safeRemote.skillVersionHash.trim()
      ? safeRemote.skillVersionHash.trim()
      : undefined;
  const skillOverrides = parseRemoteSkillOverrides(safeRemote.skillOverrides);
  const remoteSkills = cacheRemoteSkills(repoPath, skillOverrides, skillVersionHash);

  // FR-2 + HQ readiness: Org lockedKeys cannot be overridden by repo-level .vinisa.json.
  // Supports whole-object "syncTargets" lock (remote targets replace local) and "syncTargets.<id>".
  const lockedKeys = toStringArray(safeRemote.lockedKeys);
  const lockAllSyncTargets = lockedKeys.includes("syncTargets");
  const filteredLocal: Record<string, unknown> = { ...rawLocal };
  for (const key of lockedKeys) {
    if (key === "syncTargets") {
      delete filteredLocal.syncTargets;
      delete filteredLocal.sync;
      continue;
    }
    if (key.startsWith("syncTargets.")) {
      const targetId = key.slice("syncTargets.".length);
      if (filteredLocal.syncTargets && typeof filteredLocal.syncTargets === "object") {
        const localMap = { ...(filteredLocal.syncTargets as Record<string, unknown>) };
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
