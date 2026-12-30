import fs from "node:fs";
import path from "node:path";
import { extractVinisaTag } from "./ci.js";
import { redactSecrets } from "./redact.js";
import type { ProjectLog, RiskLevel, SessionEntry } from "./types.js";

export interface ReportQaItem {
  target?: string;
  question: string;
  answer: string;
  needsReview?: boolean;
}

export interface ReportSessionItem {
  project: string;
  id: string;
  branch: string;
  commitSha: string;
  riskLevel: RiskLevel;
  files: string[];
  qa: ReportQaItem[];
  url?: string;
}

export interface DeliveryReportSummary {
  title: string;
  sinceIso: string;
  generatedAt: string;
  totalProjects: number;
  totalSessions: number;
  totalQuestionsAnswered: number;
  highRiskSessions: number;
  mediumRiskSessions: number;
  lowRiskSessions: number;
  needsReviewCount: number;
  sessions: ReportSessionItem[];
}

function sanitizeText(text: string, redactTerms: string[]): string {
  return redactSecrets(text, redactTerms).text;
}

function toReportSession(
  project: string,
  s: SessionEntry,
  redactTerms: string[]
): ReportSessionItem {
  const qa: ReportQaItem[] = s.qa
    .filter((q) => !q.skipped && q.answer.trim().length > 0)
    .map((q) => {
      const target = q.file
        ? q.lines
          ? `${q.file}:${q.lines}${q.symbol ? `::${q.symbol}` : ""}`
          : `${q.file}${q.symbol ? `::${q.symbol}` : ""}`
        : q.symbol;
      return {
        ...(target ? { target: sanitizeText(target, redactTerms) } : {}),
        question: sanitizeText(q.question, redactTerms),
        answer: sanitizeText(q.answer, redactTerms),
        ...(q.needsReview ? { needsReview: true } : {}),
      };
    });

  return {
    project: sanitizeText(project, redactTerms),
    id: s.id,
    branch: s.branch,
    commitSha: s.commitSha,
    riskLevel: s.riskLevel,
    files: (s.files ?? []).map((f) => sanitizeText(f, redactTerms)),
    qa,
    ...(s.issueUrl ? { url: s.issueUrl } : {}),
  };
}

export function loadLocalReportSessions(
  dirPath: string,
  redactTerms: string[] = []
): ReportSessionItem[] {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) return [];
  const items: ReportSessionItem[] = [];

  for (const name of fs.readdirSync(resolved)) {
    if (!name.endsWith(".json")) continue;
    if (name === "package.json" || name === "package-lock.json" || name === "tsconfig.json" || name.startsWith(".")) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(resolved, name), "utf8")) as Partial<ProjectLog>;
      if (!parsed || typeof parsed.project !== "string" || !Array.isArray(parsed.sessions)) continue;
      for (const s of parsed.sessions) {
        if (s && typeof s.id === "string" && Array.isArray(s.qa)) {
          items.push(toReportSession(parsed.project, s, redactTerms));
        }
      }
    } catch {
      // Skip non-Vinisa JSON files.
    }
  }
  return items;
}

export function loadJsonlReportSessions(
  jsonlPath: string,
  redactTerms: string[] = []
): ReportSessionItem[] {
  const resolved = path.resolve(jsonlPath);
  if (!fs.existsSync(resolved)) return [];
  const items: ReportSessionItem[] = [];
  const flatGroups = new Map<string, { project: string; session: SessionEntry }>();

  for (const rawLine of fs.readFileSync(resolved, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Partial<SessionEntry> & {
        project?: string;
        sessionId?: string;
        question?: string;
        answer?: string;
        file?: string;
        lines?: string;
        symbol?: string;
        skipped?: boolean;
        needsReview?: boolean;
        wordCount?: number;
      };
      if (parsed && typeof parsed.id === "string" && Array.isArray(parsed.qa)) {
        items.push(toReportSession(parsed.project ?? "unknown", parsed as SessionEntry, redactTerms));
      } else if (parsed && typeof parsed.question === "string" && typeof parsed.answer === "string") {
        const project = parsed.project ?? "unknown";
        const sessionId = parsed.sessionId ?? "";
        const key = `${project}::${sessionId}`;
        let group = flatGroups.get(key);
        if (!group) {
          group = {
            project,
            session: {
              id: sessionId,
              mode: (parsed.mode ?? "agent-skill") as SessionEntry["mode"],
              branch: parsed.branch ?? "",
              commitSha: parsed.commitSha ?? "",
              diffSource: "last-commit",
              diffRange: "",
              diffHash: parsed.diffHash ?? "",
              riskLevel: (parsed.riskLevel ?? "low") as RiskLevel,
              files: [],
              qa: [],
            },
          };
          flatGroups.set(key, group);
        }
        if (parsed.file && !group.session.files.includes(parsed.file)) {
          group.session.files.push(parsed.file);
        }
        group.session.qa.push({
          question: parsed.question,
          answer: parsed.answer,
          ...(parsed.file ? { file: parsed.file } : {}),
          ...(parsed.lines ? { lines: parsed.lines } : {}),
          ...(parsed.symbol ? { symbol: parsed.symbol } : {}),
          ...(parsed.skipped ? { skipped: true } : {}),
          ...(parsed.needsReview ? { needsReview: true } : {}),
          ...(parsed.wordCount !== undefined ? { wordCount: parsed.wordCount } : {}),
        });
      }
    } catch {
      // Skip malformed line.
    }
  }

  for (const { project, session } of flatGroups.values()) {
    items.push(toReportSession(project, session, redactTerms));
  }

  return items;
}

function parseIssueQaItems(body: string, redactTerms: string[]): ReportQaItem[] {
  const results: ReportQaItem[] = [];
  const rows = body.split(/\r?\n/);
  for (let i = 0; i < rows.length; i += 1) {
    const line = rows[i];
    if (!/^\s*-\s*\*\*Q:\*\*/.test(line)) continue;

    let qText = line.replace(/^\s*-\s*\*\*Q:\*\*\s*/, "").trim();
    const needsReview = qText.includes("**[Needs Review]**");
    qText = qText.replace(/\s*\*\*\[Needs Review\]\*\*\s*$/, "").trim();

    let target: string | undefined;
    const targetMatch = /^`([^`]+)`\s*—\s*(.+)$/.exec(qText);
    if (targetMatch) {
      target = targetMatch[1];
      qText = targetMatch[2].trim();
    }

    const nextLine = rows[i + 1] ?? "";
    const answer = /^\s*\*\*A:\*\*/.test(nextLine)
      ? nextLine.replace(/^\s*\*\*A:\*\*\s*/, "").trim()
      : "";

    if (!answer) continue;
    results.push({
      ...(target ? { target: sanitizeText(target, redactTerms) } : {}),
      question: sanitizeText(qText, redactTerms),
      answer: sanitizeText(answer, redactTerms),
      ...(needsReview ? { needsReview: true } : {}),
    });
  }
  return results;
}

export async function fetchGitHubReportSessions(
  repos: string[],
  options: {
    since: Date;
    label?: string;
    token?: string;
    baseApi?: string;
    timeoutMs?: number;
    redactTerms?: string[];
  }
): Promise<ReportSessionItem[]> {
  const baseApi = (options.baseApi || "https://api.github.com").replace(/\/+$/, "");
  const label = options.label || "vinisa";
  const timeoutMs = options.timeoutMs ?? 8000;
  const redactTerms = options.redactTerms ?? [];
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "vinisa-cli",
  };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  const items: ReportSessionItem[] = [];
  const sinceIso = options.since.toISOString();

  for (const repo of repos) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${baseApi}/repos/${repo}/issues?labels=${encodeURIComponent(label)}&state=all&since=${encodeURIComponent(sinceIso)}&per_page=100`;
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) continue;
      const issues = (await res.json()) as Array<{
        html_url?: string;
        body?: string | null;
        created_at?: string;
        pull_request?: unknown;
      }>;
      if (!Array.isArray(issues)) continue;

      for (const issue of issues) {
        if (issue.pull_request) continue;
        const body = typeof issue.body === "string" ? issue.body : "";
        const tag = extractVinisaTag(body);
        const riskRaw = tag?.risk;
        const riskLevel: RiskLevel =
          riskRaw === "high" || riskRaw === "medium" || riskRaw === "low" ? riskRaw : "medium";

        items.push({
          project: sanitizeText(repo, redactTerms),
          id: tag?.ts || issue.created_at || new Date().toISOString(),
          branch: "github",
          commitSha: tag?.commitSha || "unknown",
          riskLevel,
          files: Array.isArray(tag?.files) ? tag.files.map((f) => sanitizeText(f, redactTerms)) : [],
          qa: parseIssueQaItems(body, redactTerms),
          ...(issue.html_url ? { url: issue.html_url } : {}),
        });
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  return items;
}

export function buildDeliveryReport(
  sessions: ReportSessionItem[],
  options: {
    since: Date;
    project?: string;
    title?: string;
    now?: Date;
  }
): DeliveryReportSummary {
  const projectFilter = options.project?.trim().toLowerCase();
  const filtered = sessions
    .filter((s) => {
      if (projectFilter && s.project.toLowerCase() !== projectFilter) return false;
      const ts = new Date(s.id).getTime();
      return Number.isNaN(ts) ? true : ts >= options.since.getTime();
    })
    .sort((a, b) => b.id.localeCompare(a.id));

  const projectSet = new Set(filtered.map((s) => s.project));
  const now = options.now ?? new Date();

  return {
    title: options.title?.trim() || "Human Engineering Verification Report",
    sinceIso: options.since.toISOString(),
    generatedAt: now.toISOString(),
    totalProjects: projectSet.size,
    totalSessions: filtered.length,
    totalQuestionsAnswered: filtered.reduce((sum, s) => sum + s.qa.length, 0),
    highRiskSessions: filtered.filter((s) => s.riskLevel === "high").length,
    mediumRiskSessions: filtered.filter((s) => s.riskLevel === "medium").length,
    lowRiskSessions: filtered.filter((s) => s.riskLevel === "low").length,
    needsReviewCount: filtered.reduce(
      (sum, s) => sum + s.qa.filter((q) => q.needsReview).length,
      0
    ),
    sessions: filtered,
  };
}

export function formatDeliveryReportMarkdown(report: DeliveryReportSummary): string {
  const lines: string[] = [
    `# ${report.title}`,
    "",
    `**Period:** Since ${report.sinceIso.slice(0, 10)} | **Generated:** ${report.generatedAt.slice(0, 10)}`,
    "",
    "| Metric | Count |",
    "| :--- | ---: |",
    `| Projects Covered | ${report.totalProjects} |`,
    `| Verified Changes (Sessions) | ${report.totalSessions} |`,
    `| Engineer Explanations Recorded | ${report.totalQuestionsAnswered} |`,
    `| High-Risk Changes Verified | ${report.highRiskSessions} |`,
    `| Flagged for Senior Review | ${report.needsReviewCount} |`,
    "",
  ];

  if (report.sessions.length === 0) {
    lines.push("_No verified sessions recorded in this period._");
    return lines.join("\n");
  }

  for (const s of report.sessions) {
    const ref = s.url ? `[${s.commitSha}](${s.url})` : `\`${s.commitSha}\``;
    const scope = s.files.slice(0, 4).map((f) => `\`${f}\``).join(", ") || "_none_";
    lines.push(`## ${s.project} — ${ref} (${s.riskLevel.toUpperCase()} Risk)`);
    lines.push(`- **Date:** ${s.id.slice(0, 10)} | **Branch:** \`${s.branch}\` | **Scope:** ${scope}`);
    for (const q of s.qa) {
      const target = q.target ? `\`${q.target}\` — ` : "";
      const flag = q.needsReview ? " **[Needs Review]**" : "";
      lines.push(`- **Q:** ${target}${q.question}${flag}`);
      lines.push(`  **A:** ${q.answer}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatDeliveryReportHtml(report: DeliveryReportSummary): string {
  const sessionCards =
    report.sessions.length === 0
      ? `<p class="empty">No verified sessions recorded in this period.</p>`
      : report.sessions
          .map((s) => {
            const qaHtml = s.qa
              .map((q) => {
                const target = q.target ? `<code class="target">${escapeHtml(q.target)}</code> ` : "";
                const badge = q.needsReview ? `<span class="badge review">Needs Review</span>` : "";
                return `<div class="qa">
                  <div class="q"><strong>Q:</strong> ${target}${escapeHtml(q.question)} ${badge}</div>
                  <div class="a"><strong>A:</strong> ${escapeHtml(q.answer)}</div>
                </div>`;
              })
              .join("\n");
            const filesHtml = s.files.slice(0, 4).map((f) => `<code>${escapeHtml(f)}</code>`).join(" ");
            const shaHtml = s.url
              ? `<a href="${escapeHtml(s.url)}">${escapeHtml(s.commitSha)}</a>`
              : `<code>${escapeHtml(s.commitSha)}</code>`;

            return `<section class="card">
              <div class="card-head">
                <div><strong>${escapeHtml(s.project)}</strong> &middot; ${shaHtml} <span class="muted">(${escapeHtml(s.branch)})</span></div>
                <span class="badge risk-${s.riskLevel}">${s.riskLevel.toUpperCase()}</span>
              </div>
              <div class="meta">Date: ${escapeHtml(s.id.slice(0, 10))} &middot; Scope: ${filesHtml || "<em>none</em>"}</div>
              ${qaHtml}
            </section>`;
          })
          .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(report.title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color: #111827; max-width: 880px; margin: 32px auto; padding: 0 20px; line-height: 1.5; }
    h1 { margin: 0 0 6px; font-size: 24px; }
    .sub { color: #6b7280; font-size: 14px; margin-bottom: 20px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-bottom: 24px; }
    .stat { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; background: #f9fafb; }
    .stat .num { font-size: 22px; font-weight: 700; }
    .stat .lbl { font-size: 12px; color: #6b7280; }
    .card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin-bottom: 14px; break-inside: avoid; }
    .card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
    .meta { font-size: 12px; color: #6b7280; margin-bottom: 10px; }
    .qa { border-top: 1px solid #f3f4f6; padding-top: 8px; margin-top: 8px; font-size: 14px; }
    .a { margin-top: 4px; color: #1f2937; }
    .badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; }
    .risk-high { background: #fee2e2; color: #991b1b; }
    .risk-medium { background: #fef3c7; color: #92400e; }
    .risk-low { background: #dcfce7; color: #166534; }
    .review { background: #ede9fe; color: #5b21b6; margin-left: 6px; }
    code { background: #f3f4f6; padding: 1px 5px; border-radius: 4px; font-size: 12px; }
    .muted { color: #6b7280; font-size: 13px; }
    @media print { body { margin: 12px; } }
  </style>
</head>
<body>
  <h1>${escapeHtml(report.title)}</h1>
  <div class="sub">Period: since ${escapeHtml(report.sinceIso.slice(0, 10))} &middot; Generated: ${escapeHtml(report.generatedAt.slice(0, 10))} &middot; Verified by Vinisa (විනිස)</div>
  <div class="grid">
    <div class="stat"><div class="num">${report.totalProjects}</div><div class="lbl">Projects</div></div>
    <div class="stat"><div class="num">${report.totalSessions}</div><div class="lbl">Verified Sessions</div></div>
    <div class="stat"><div class="num">${report.totalQuestionsAnswered}</div><div class="lbl">Human Explanations</div></div>
    <div class="stat"><div class="num">${report.highRiskSessions}</div><div class="lbl">High-Risk Verified</div></div>
    <div class="stat"><div class="num">${report.needsReviewCount}</div><div class="lbl">Flagged Needs Review</div></div>
  </div>
  ${sessionCards}
</body>
</html>`;
}
