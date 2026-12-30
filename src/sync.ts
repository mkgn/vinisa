import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { formatWalkthroughMarkdown } from "./storage.js";
import type { RiskLevel, SessionEntry, SyncConfig } from "./types.js";

export interface SyncOutcome {
  attempted: boolean;
  ok: boolean;
  skipped?: boolean;
  action?: "created" | "updated";
  reason?: string;
  target?: string;
  issueNumber?: number;
  error?: string;
}

export interface SyncOptions {
  allowedSyncRepos?: string[];
}

export interface SyncContext {
  project: string;
  repoPath: string;
  session: SessionEntry;
  config: SyncConfig;
  options: SyncOptions;
}

export interface SyncAdapter {
  id: string;
  validate(config: SyncConfig): string | null;
  push(ctx: SyncContext): Promise<SyncOutcome>;
}

export interface FlatSessionRow {
  sessionId: string;
  timestamp: string;
  project: string;
  tabName: string;
  repoPath: string;
  branch: string;
  commitSha: string;
  diffHash: string;
  riskLevel: RiskLevel;
  mode: string;
  file: string;
  lines: string;
  symbol: string;
  question: string;
  answer: string;
  skipped: boolean;
  needsReview: boolean;
  wordCount: number;
  skillLevel: string;
}

const RISK_RANK: Record<RiskLevel, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

export function flattenSessionRows(
  project: string,
  repoPath: string,
  session: SessionEntry,
  tabName?: string
): FlatSessionRow[] {
  const resolvedTab = tabName?.trim() || project;
  return session.qa.map((q) => ({
    sessionId: session.id,
    timestamp: session.id,
    project,
    tabName: resolvedTab,
    repoPath,
    branch: session.branch,
    commitSha: session.commitSha,
    diffHash: session.diffHash,
    riskLevel: session.riskLevel,
    mode: session.mode,
    file: q.file ?? session.files[0] ?? "",
    lines: q.lines ?? "",
    symbol: q.symbol ?? "",
    question: q.question,
    answer: q.answer,
    skipped: Boolean(q.skipped),
    needsReview: Boolean(q.needsReview),
    wordCount: q.wordCount ?? 0,
    skillLevel: session.skillLevel ?? "",
  }));
}

export function parseGitHubRepoFromRemote(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  const httpsMatch = /github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(trimmed);
  if (!httpsMatch) return null;
  return `${httpsMatch[1]}/${httpsMatch[2]}`;
}

function detectGitHubRepo(repoPath: string): string | null {
  try {
    const remote = execFileSync("git", ["-C", repoPath, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return parseGitHubRepoFromRemote(remote);
  } catch {
    return null;
  }
}

interface GitHubIssueSummary {
  number: number;
  html_url?: string;
  body?: string | null;
  pull_request?: unknown;
}

async function findExistingVinisaIssue(
  baseApi: string,
  repo: string,
  headers: Record<string, string>,
  session: SessionEntry,
  primaryLabel: string,
  timeoutMs: number
): Promise<GitHubIssueSummary | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const queryUrl = `${baseApi}/repos/${repo}/issues?labels=${encodeURIComponent(primaryLabel)}&state=all&per_page=50`;
  try {
    const res = await fetch(queryUrl, { headers, signal: controller.signal });
    if (!res.ok) return null;
    const items = (await res.json()) as unknown;
    if (!Array.isArray(items)) return null;

    const hashNeedle = `"diffHash":"${session.diffHash}"`;
    const commitNeedle =
      session.commitSha && session.commitSha !== "NO_COMMITS"
        ? `"commitSha":"${session.commitSha}"`
        : null;

    for (const raw of items) {
      const issue = raw as GitHubIssueSummary;
      if (!issue || typeof issue.number !== "number" || issue.pull_request) continue;
      const body = typeof issue.body === "string" ? issue.body : "";
      if (body.includes(hashNeedle)) return issue;
      if (commitNeedle && body.includes(commitNeedle)) return issue;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

const localAdapter: SyncAdapter = {
  id: "local",
  validate: () => null,
  push: async () => ({ attempted: false, ok: true, skipped: true }),
};

const jsonlAdapter: SyncAdapter = {
  id: "jsonl",
  validate: (cfg) => (!cfg.jsonlPath ? "Missing syncTargets.<id>.jsonlPath in .vinisa.json" : null),
  push: async ({ project, repoPath, session, config }) => {
    const resolved = path.isAbsolute(config.jsonlPath!)
      ? config.jsonlPath!
      : path.resolve(repoPath, config.jsonlPath!);
    try {
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      if (config.payloadFormat === "flat") {
        const rows = flattenSessionRows(project, repoPath, session, config.tabName);
        const content = rows.map((r) => JSON.stringify(r)).join("\n");
        if (content) fs.appendFileSync(resolved, `${content}\n`, "utf8");
      } else {
        fs.appendFileSync(resolved, `${JSON.stringify({ project, repoPath, ...session })}\n`, "utf8");
      }
      return { attempted: true, ok: true, action: "created", target: resolved };
    } catch (err) {
      return { attempted: true, ok: false, target: resolved, error: (err as Error).message };
    }
  },
};

const httpAdapter: SyncAdapter = {
  id: "http",
  validate: (cfg) => (!cfg.endpoint ? "Missing syncTargets.<id>.endpoint in .vinisa.json" : null),
  push: async ({ project, repoPath, session, config }) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 3000);
    const headers: Record<string, string> = { "content-type": "application/json" };

    const tokenEnvName = config.tokenEnv ?? "VINISA_SYNC_TOKEN";
    const token = process.env[tokenEnvName]?.trim();
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const payload =
      config.payloadFormat === "flat"
        ? {
            ...(config.tabName ? { tabName: config.tabName } : {}),
            rows: flattenSessionRows(project, repoPath, session, config.tabName),
          }
        : { project, repoPath, session };

    try {
      const res = await fetch(config.endpoint!, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: { ok?: boolean; error?: string } | null = null;
      try {
        parsed = text ? (JSON.parse(text) as { ok?: boolean; error?: string }) : null;
      } catch {
        // Non-JSON 2xx response is allowed for generic webhooks.
      }
      if (!res.ok) {
        return {
          attempted: true,
          ok: false,
          target: config.endpoint,
          error: `HTTP ${res.status} ${res.statusText}`.trim(),
        };
      }
      if (parsed && parsed.ok === false) {
        return {
          attempted: true,
          ok: false,
          target: config.endpoint,
          error: parsed.error || "Remote endpoint returned ok: false",
        };
      }
      return { attempted: true, ok: true, action: "created", target: config.endpoint };
    } catch (err) {
      return {
        attempted: true,
        ok: false,
        target: config.endpoint,
        error: (err as Error).message,
      };
    } finally {
      clearTimeout(timeout);
    }
  },
};

const githubIssueAdapter: SyncAdapter = {
  id: "github-issue",
  validate: () => null,
  push: async ({ project, repoPath, session, config, options }) => {
    const repo = config.repo?.trim() || detectGitHubRepo(repoPath);
    if (!repo) {
      return {
        attempted: true,
        ok: false,
        error: 'Could not determine GitHub repo. Set "syncTargets.<id>.repo": "owner/repo" in .vinisa.json.',
      };
    }

    const allowed = options.allowedSyncRepos ?? [];
    if (allowed.length > 0 && !allowed.some((r) => r.toLowerCase() === repo.toLowerCase())) {
      return {
        attempted: true,
        ok: false,
        target: `https://github.com/${repo}/issues`,
        error: `Target repo "${repo}" is blocked by allowedSyncRepos policy in .vinisa.json.`,
      };
    }

    const tokenEnvName = config.tokenEnv ?? "GITHUB_TOKEN";
    const token = process.env[tokenEnvName]?.trim() || process.env.GH_TOKEN?.trim();
    if (!token) {
      return {
        attempted: true,
        ok: false,
        target: `https://github.com/${repo}/issues`,
        error: `Missing GitHub token in env var "${tokenEnvName}" (or GH_TOKEN).`,
      };
    }

    const primaryLabel = config.labels && config.labels.length > 0 ? config.labels[0] : "vinisa";
    const hasNeedsReview = session.qa.some((q) => q.needsReview);
    const labels = Array.from(
      new Set([
        ...(config.labels && config.labels.length > 0 ? config.labels : ["vinisa"]),
        `risk:${session.riskLevel}`,
        ...(hasNeedsReview ? ["needs-review"] : []),
      ])
    );

    const title = `[vinisa] ${project} ${session.branch}@${session.commitSha} (${session.riskLevel})`;
    const body = formatWalkthroughMarkdown(session);
    const baseApi = (config.endpoint?.trim() || "https://api.github.com").replace(/\/+$/, "");
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "vinisa-cli",
    };

    const timeoutMs = config.timeoutMs ?? 8000;
    let existingNumber = session.issueNumber;
    if (existingNumber === undefined) {
      const found = await findExistingVinisaIssue(baseApi, repo, headers, session, primaryLabel, timeoutMs);
      if (found) {
        existingNumber = found.number;
      }
    }

    const isUpdate = existingNumber !== undefined;
    const apiUrl = isUpdate
      ? `${baseApi}/repos/${repo}/issues/${existingNumber}`
      : `${baseApi}/repos/${repo}/issues`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(apiUrl, {
        method: isUpdate ? "PATCH" : "POST",
        headers,
        body: JSON.stringify({ title, body, labels }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const detail = (await res.text()).slice(0, 200);
        return {
          attempted: true,
          ok: false,
          target: apiUrl,
          error: `GitHub API ${res.status} ${res.statusText}${detail ? `: ${detail}` : ""}`.trim(),
        };
      }

      const result = (await res.json()) as { html_url?: string; number?: number };
      const issueNumber = result.number ?? existingNumber;
      return {
        attempted: true,
        ok: true,
        action: isUpdate ? "updated" : "created",
        issueNumber,
        target: result.html_url ?? `https://github.com/${repo}/issues/${issueNumber ?? ""}`,
      };
    } catch (err) {
      return {
        attempted: true,
        ok: false,
        target: apiUrl,
        error: (err as Error).message,
      };
    } finally {
      clearTimeout(timeout);
    }
  },
};

const SYNC_ADAPTERS = new Map<string, SyncAdapter>([
  [localAdapter.id, localAdapter],
  [jsonlAdapter.id, jsonlAdapter],
  [httpAdapter.id, httpAdapter],
  [githubIssueAdapter.id, githubIssueAdapter],
]);

export function registerSyncAdapter(adapter: SyncAdapter): void {
  SYNC_ADAPTERS.set(adapter.id, adapter);
}

export function getSyncAdapter(type: string): SyncAdapter | undefined {
  return SYNC_ADAPTERS.get(type);
}

export async function syncSession(
  project: string,
  repoPath: string,
  session: SessionEntry,
  syncConfig: SyncConfig,
  options: SyncOptions = {}
): Promise<SyncOutcome> {
  if (!syncConfig || syncConfig.type === "local") {
    return { attempted: false, ok: true, skipped: true };
  }

  if (syncConfig.minRiskToSync) {
    const required = RISK_RANK[syncConfig.minRiskToSync];
    const actual = RISK_RANK[session.riskLevel];
    if (actual < required) {
      return {
        attempted: false,
        ok: true,
        skipped: true,
        reason: `Risk "${session.riskLevel}" below minRiskToSync "${syncConfig.minRiskToSync}"`,
      };
    }
  }

  const adapter = getSyncAdapter(syncConfig.type);
  if (!adapter) {
    return { attempted: false, ok: false, error: `Unsupported sync type "${syncConfig.type}"` };
  }

  const validationError = adapter.validate(syncConfig);
  if (validationError) {
    return { attempted: true, ok: false, error: validationError };
  }

  return adapter.push({ project, repoPath, session, config: syncConfig, options });
}

export interface AdapterTestResult {
  ok: boolean;
  adapter: string;
  target?: string;
  message: string;
  error?: string;
}

export async function testSyncAdapter(
  repoPath: string,
  syncConfig: SyncConfig,
  options: SyncOptions = {}
): Promise<AdapterTestResult> {
  if (!syncConfig || syncConfig.type === "local") {
    return {
      ok: true,
      adapter: "local",
      message: "Local JSON storage only — no external adapter configured. Vinisa is ready for work.",
    };
  }

  const adapter = getSyncAdapter(syncConfig.type);
  if (!adapter) {
    return {
      ok: false,
      adapter: syncConfig.type,
      message: `Unsupported sync adapter "${syncConfig.type}".`,
      error: `Unsupported sync type "${syncConfig.type}"`,
    };
  }

  const validationError = adapter.validate(syncConfig);
  if (validationError) {
    return {
      ok: false,
      adapter: syncConfig.type,
      message: validationError,
      error: validationError,
    };
  }

  if (syncConfig.type === "jsonl") {
    const resolved = path.isAbsolute(syncConfig.jsonlPath!)
      ? syncConfig.jsonlPath!
      : path.resolve(repoPath, syncConfig.jsonlPath!);
    try {
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.accessSync(dir, fs.constants.W_OK);
      return {
        ok: true,
        adapter: "jsonl",
        target: resolved,
        message: `JSONL sink is writable (${resolved}). Vinisa is ready for work.`,
      };
    } catch (err) {
      const msg = (err as Error).message;
      return {
        ok: false,
        adapter: "jsonl",
        target: resolved,
        message: `JSONL sink directory is not writable: ${msg}`,
        error: msg,
      };
    }
  }

  if (syncConfig.type === "http") {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), syncConfig.timeoutMs ?? 8000);
    const headers: Record<string, string> = { "content-type": "application/json" };
    const tokenEnvName = syncConfig.tokenEnv ?? "VINISA_SYNC_TOKEN";
    const token = process.env[tokenEnvName]?.trim();
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const probeBody =
      syncConfig.payloadFormat === "flat"
        ? { rows: [] }
        : { ping: true, vinisaTest: true };

    try {
      const res = await fetch(syncConfig.endpoint!, {
        method: "POST",
        headers,
        body: JSON.stringify(probeBody),
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: { ok?: boolean; error?: string } | null = null;
      try {
        parsed = text ? (JSON.parse(text) as { ok?: boolean; error?: string }) : null;
      } catch {
        // Non-JSON 2xx is fine for generic webhooks.
      }

      if (!res.ok) {
        const err = `HTTP ${res.status} ${res.statusText}`.trim();
        return {
          ok: false,
          adapter: "http",
          target: syncConfig.endpoint,
          message: `HTTP adapter check failed: ${err}`,
          error: err,
        };
      }
      if (parsed && parsed.ok === false) {
        const err = parsed.error || "Endpoint returned ok: false";
        return {
          ok: false,
          adapter: "http",
          target: syncConfig.endpoint,
          message: `HTTP adapter rejected probe: ${err}`,
          error: err,
        };
      }

      return {
        ok: true,
        adapter: "http",
        target: syncConfig.endpoint?.split("?")[0],
        message: "HTTP adapter connected and verified. Vinisa is ready for work.",
      };
    } catch (err) {
      const msg = (err as Error).message;
      return {
        ok: false,
        adapter: "http",
        target: syncConfig.endpoint?.split("?")[0],
        message: `HTTP adapter unreachable: ${msg}`,
        error: msg,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  if (syncConfig.type === "github-issue") {
    const repo = syncConfig.repo?.trim() || detectGitHubRepo(repoPath);
    if (!repo) {
      const err = 'Could not determine GitHub repo. Set "syncTargets.<id>.repo": "owner/repo" in .vinisa.json.';
      return { ok: false, adapter: "github-issue", message: err, error: err };
    }
    const allowed = options.allowedSyncRepos ?? [];
    if (allowed.length > 0 && !allowed.some((r) => r.toLowerCase() === repo.toLowerCase())) {
      const err = `Target repo "${repo}" is blocked by allowedSyncRepos policy in .vinisa.json.`;
      return { ok: false, adapter: "github-issue", target: repo, message: err, error: err };
    }

    const tokenEnvName = syncConfig.tokenEnv ?? "GITHUB_TOKEN";
    const token = process.env[tokenEnvName]?.trim() || process.env.GH_TOKEN?.trim();
    if (!token) {
      const err = `Missing GitHub token in env var "${tokenEnvName}" (or GH_TOKEN).`;
      return { ok: false, adapter: "github-issue", target: repo, message: err, error: err };
    }

    const baseApi = (syncConfig.endpoint?.trim() || "https://api.github.com").replace(/\/+$/, "");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), syncConfig.timeoutMs ?? 8000);
    try {
      const res = await fetch(`${baseApi}/repos/${repo}`, {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "vinisa-cli",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = `GitHub API ${res.status} ${res.statusText}`.trim();
        return { ok: false, adapter: "github-issue", target: repo, message: err, error: err };
      }
      return {
        ok: true,
        adapter: "github-issue",
        target: repo,
        message: `GitHub Issues adapter connected to ${repo}. Vinisa is ready for work.`,
      };
    } catch (err) {
      const msg = (err as Error).message;
      return { ok: false, adapter: "github-issue", target: repo, message: msg, error: msg };
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    ok: true,
    adapter: syncConfig.type,
    message: `Adapter "${syncConfig.type}" validated. Vinisa is ready for work.`,
  };
}

export async function syncSessionTargets(
  project: string,
  repoPath: string,
  session: SessionEntry,
  targets: Record<string, SyncConfig>,
  options: SyncOptions = {}
): Promise<Record<string, SyncOutcome>> {
  const outcomes: Record<string, SyncOutcome> = {};
  for (const [targetId, targetConfig] of Object.entries(targets)) {
    // A2 fix: skip targets that already succeeded for this session (prevents duplicate rows on retry).
    if (session.syncResults?.[targetId]?.synced === true) {
      outcomes[targetId] = {
        attempted: false,
        ok: true,
        skipped: true,
        reason: `Target "${targetId}" already synced.`,
      };
      continue;
    }
    outcomes[targetId] = await syncSession(project, repoPath, session, targetConfig, options);
  }
  return outcomes;
}

export interface MultiAdapterTestResult {
  ok: boolean;
  results: Array<AdapterTestResult & { id: string }>;
}

export async function testSyncTargets(
  repoPath: string,
  targets: Record<string, SyncConfig>,
  options: SyncOptions = {}
): Promise<MultiAdapterTestResult> {
  const entries = Object.entries(targets);
  if (entries.length === 0) {
    const localRes = await testSyncAdapter(repoPath, { type: "local" }, options);
    return { ok: true, results: [{ id: "local", ...localRes }] };
  }

  const results: Array<AdapterTestResult & { id: string }> = [];
  for (const [id, cfg] of entries) {
    const res = await testSyncAdapter(repoPath, cfg, options);
    results.push({ id, ...res });
  }
  return {
    ok: results.every((r) => r.ok),
    results,
  };
}
