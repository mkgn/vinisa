import fs from "node:fs";
import path from "node:path";
import type { ProjectLog, SessionEntry } from "./types.js";

export function sanitizeFileName(projectName: string): string {
  const cleaned = projectName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "project";
}

export function getLogFilePath(projectName: string, outDir?: string, repoPath?: string): string {
  const dir = outDir ? path.resolve(outDir) : repoPath ? path.resolve(repoPath) : process.cwd();
  return path.join(dir, `${sanitizeFileName(projectName)}.json`);
}

export function loadProjectLog(
  projectName: string,
  repoPath: string,
  outDir?: string
): ProjectLog {
  const filePath = getLogFilePath(projectName, outDir, repoPath);
  if (!fs.existsSync(filePath)) {
    return {
      project: projectName,
      repoPath,
      sessions: [],
    };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as ProjectLog;
  if (!Array.isArray(parsed.sessions)) {
    parsed.sessions = [];
  }
  return parsed;
}

export function findSessionByDiffHash(
  projectName: string,
  repoPath: string,
  diffHash: string,
  outDir?: string
): SessionEntry | null {
  const log = loadProjectLog(projectName, repoPath, outDir);
  for (let i = log.sessions.length - 1; i >= 0; i -= 1) {
    const s = log.sessions[i];
    if (s.diffHash === diffHash) {
      return s;
    }
  }
  return null;
}

export function appendSession(
  projectName: string,
  repoPath: string,
  session: SessionEntry,
  outDir?: string
): string {
  const filePath = getLogFilePath(projectName, outDir, repoPath);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const log = loadProjectLog(projectName, repoPath, outDir);
  log.project = projectName;
  log.repoPath = repoPath;
  log.sessions.push(session);
  fs.writeFileSync(filePath, `${JSON.stringify(log, null, 2)}\n`, "utf8");
  return filePath;
}

export function updateSessionTargetResult(
  projectName: string,
  repoPath: string,
  sessionId: string,
  targetId: string,
  status: {
    synced: boolean;
    syncedAt?: string;
    error?: string;
    issueNumber?: number;
    issueUrl?: string;
  },
  outDir?: string
): boolean {
  const filePath = getLogFilePath(projectName, outDir, repoPath);
  if (!fs.existsSync(filePath)) return false;

  const log = loadProjectLog(projectName, repoPath, outDir);
  const target = log.sessions.find((s) => s.id === sessionId);
  if (!target) return false;

  if (!target.syncResults) {
    target.syncResults = {};
  }
  const entry = {
    synced: status.synced,
    ...(status.synced ? { syncedAt: status.syncedAt ?? new Date().toISOString() } : {}),
    ...(status.error ? { error: status.error } : {}),
    ...(status.issueNumber !== undefined ? { issueNumber: status.issueNumber } : {}),
    ...(status.issueUrl ? { issueUrl: status.issueUrl } : {}),
  };
  target.syncResults[targetId] = entry;

  // Keep top-level summary fields updated for easy inspection.
  const allResults = Object.values(target.syncResults);
  target.synced = allResults.length > 0 && allResults.every((r) => r.synced);
  if (target.synced) {
    target.syncedAt = status.syncedAt ?? new Date().toISOString();
    delete target.syncError;
  } else {
    target.syncError = allResults
      .filter((r) => !r.synced && r.error)
      .map((r) => r.error)
      .join("; ");
  }
  if (status.issueNumber !== undefined) target.issueNumber = status.issueNumber;
  if (status.issueUrl) target.issueUrl = status.issueUrl;

  fs.writeFileSync(filePath, `${JSON.stringify(log, null, 2)}\n`, "utf8");
  return true;
}

export function formatWalkthroughMarkdown(session: SessionEntry): string {
  const lines: string[] = ["### Author Walkthrough"];

  for (const item of session.qa) {
    if (item.skipped) continue;
    const fileWithLines = item.file
      ? item.lines
        ? `${item.file}:${item.lines}`
        : item.file
      : "";
    const target = fileWithLines && item.symbol
      ? ` \`${fileWithLines}::${item.symbol}\``
      : item.symbol
        ? ` \`${item.symbol}\``
        : fileWithLines
          ? ` \`${fileWithLines}\``
          : "";
    const reviewTag = item.needsReview ? " **[Needs Review]**" : "";
    lines.push(`- **Q:**${target ? `${target} —` : ""} ${item.question}${reviewTag}`);
    lines.push(`  **A:** ${item.answer}`);
  }

  const scope = session.files.length > 0 ? session.files.map((f) => `\`${f}\``).join(", ") : "_none_";
  const riskLabel = session.riskLevel.charAt(0).toUpperCase() + session.riskLevel.slice(1);
  const levelPart = session.skillLevel ? `, Level: ${session.skillLevel}` : "";
  lines.push(`- **Scope:** ${scope} (Risk: ${riskLabel}${levelPart}, Commit: \`${session.commitSha}\`)`);

  const meta = {
    version: 1,
    mode: session.mode,
    diffHash: session.diffHash,
    risk: session.riskLevel,
    ...(session.skillLevel ? { skillLevel: session.skillLevel } : {}),
    commitSha: session.commitSha,
    files: session.files,
    questions: session.qa.length,
    skipped: session.qa.filter((q) => q.skipped).length,
    needsReview: session.qa.filter((q) => q.needsReview).length,
    ...(session.model ? { model: session.model } : {}),
    ts: session.id,
  };

  lines.push("");
  lines.push(`<!-- vinisa:v1 ${JSON.stringify(meta)} -->`);
  return lines.join("\n");
}

const WALKTHROUGH_BLOCK_REGEX = /### Author Walkthrough[\s\S]*?<!--\s*vinisa:v1\s+[\s\S]*?-->/m;

export function mergeWalkthroughIntoBody(existingBody: string, walkthroughMarkdown: string): string {
  const trimmed = existingBody.trim();
  if (!trimmed) {
    return walkthroughMarkdown;
  }
  if (WALKTHROUGH_BLOCK_REGEX.test(trimmed)) {
    return trimmed.replace(WALKTHROUGH_BLOCK_REGEX, walkthroughMarkdown);
  }
  return `${trimmed}\n\n${walkthroughMarkdown}`;
}
