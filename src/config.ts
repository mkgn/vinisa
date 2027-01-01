import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getPresetConfig } from "./presets.js";
import type {
  AdaptiveQuestionsConfig,
  PresetName,
  QuestionMode,
  ReceiptConfig,
  ScopeMode,
  SkillLevel,
  SyncConfig,
  SyncType,
} from "./types.js";

export const CONFIG_FILE_NAME = ".vinisa.json";
export const CURRENT_SCHEMA_VERSION = 1;
const POLICY_CACHE_FILE = "vinisa-policy-cache.json";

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

function parseAdaptiveConfig(
  raw: unknown,
  fallback: AdaptiveQuestionsConfig = DEFAULT_ADAPTIVE_QUESTIONS
): AdaptiveQuestionsConfig {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const obj = raw as Record<string, unknown>;
  return {
    base: clampInt(obj.base, fallback.base, 1, 20),
    perNewUnits: clampInt(obj.perNewUnits, fallback.perNewUnits, 1, 50),
    perHighRiskFile: clampInt(obj.perHighRiskFile, fallback.perHighRiskFile, 0, 10),
    min: clampInt(obj.min, fallback.min, 1, 20),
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
    ...(mergedTargets && Object.keys(mergedTargets).length > 0 ? { syncTargets: mergedTargets } : {}),
  };
}

export function computeQuestionBudget(
  config: ReceiptConfig,
  totalAddedUnits: number,
  highRiskFileCount: number
): { recommendedQuestions: number; questionBreakdown: string } {
  if (config.questionMode === "fixed") {
    return {
      recommendedQuestions: config.maxQuestions,
      questionBreakdown: `fixed max ${config.maxQuestions}`,
    };
  }

  const a = config.adaptiveQuestions;
  const fromUnits = Math.floor(Math.max(0, totalAddedUnits) / a.perNewUnits);
  const extraHighRiskFiles = Math.max(0, highRiskFileCount - 1);
  const fromRisk = extraHighRiskFiles * a.perHighRiskFile;
  const raw = a.base + fromUnits + fromRisk;
  const recommendedQuestions = Math.min(config.maxQuestions, Math.max(a.min, raw));

  const parts = [`base ${a.base}`];
  if (fromUnits > 0) parts.push(`+${fromUnits} (${totalAddedUnits} added units)`);
  if (fromRisk > 0) parts.push(`+${fromRisk} (${highRiskFileCount} high-risk files)`);
  if (raw > config.maxQuestions) parts.push(`capped at max ${config.maxQuestions}`);

  return {
    recommendedQuestions,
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
  source: "default" | ".vinisa.json" | "remote+local" | "preset";
  path?: string;
  extendsUrl?: string;
  lockedKeys?: string[];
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
  policy: Record<string, unknown>;
}

function getCachePath(repoPath: string): string | null {
  try {
    const out = execFileSync("git", ["-C", repoPath, "rev-parse", "--git-path", POLICY_CACHE_FILE], {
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
  return path.join(gitDir, POLICY_CACHE_FILE);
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
  if (cached && Date.now() - cached.fetchedAt < ttlMs) {
    remoteRaw = cached.policy;
  } else {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const headers: Record<string, string> = { accept: "application/json" };
    const token = process.env.VINISA_SYNC_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    try {
      const res = await fetch(extendsUrl, { headers, signal: controller.signal });
      if (res.ok) {
        const data = (await res.json()) as unknown;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          remoteRaw = data as Record<string, unknown>;
          writePolicyCache(cachePath, { url: extendsUrl, fetchedAt: Date.now(), policy: remoteRaw });
        }
      }
    } catch {
      // Offline fallback to stale cache or local config.
    } finally {
      clearTimeout(timeout);
    }

    if (!remoteRaw && cached) {
      remoteRaw = cached.policy;
    }
  }

  if (!remoteRaw) {
    return localLoaded;
  }

  // Never allow chained remote extends (prevents redirect loops / SSRF chains).
  const safeRemote = { ...remoteRaw };
  delete safeRemote.extends;

  // FR-2: Org lockedKeys cannot be overridden by repo-level .vinisa.json (supports "syncTargets.<id>").
  const lockedKeys = toStringArray(safeRemote.lockedKeys);
  const filteredLocal: Record<string, unknown> = { ...rawLocal };
  for (const key of lockedKeys) {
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
  if (lockedKeys.length > 0) {
    merged.lockedKeys = lockedKeys;
  }

  return {
    config: merged,
    source: "remote+local",
    path: localLoaded.path,
    extendsUrl,
    ...(lockedKeys.length > 0 ? { lockedKeys } : {}),
  };
}
