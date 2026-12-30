import fs from "node:fs";
import path from "node:path";
import { extractVinisaTag } from "./ci.js";
import type { ProjectLog, RiskLevel, SessionEntry } from "./types.js";

export interface DigestRecord {
  project: string;
  id: string;
  branch: string;
  commitSha: string;
  riskLevel: RiskLevel;
  files: string[];
  questionsCount: number;
  skippedCount: number;
  needsReviewItems: Array<{
    target?: string;
    question: string;
    answer: string;
  }>;
  url?: string;
}

export interface ProjectDigestGroup {
  project: string;
  totalSessions: number;
  highRiskCount: number;
  mediumRiskCount: number;
  lowRiskCount: number;
  needsReviewCount: number;
  skippedQuestionsCount: number;
  records: DigestRecord[];
}

export interface DigestSummary {
  sinceIso: string;
  generatedAt: string;
  totalProjects: number;
  totalSessions: number;
  highRiskSessions: number;
  totalNeedsReview: number;
  totalSkippedQuestions: number;
  projects: ProjectDigestGroup[];
}

export function parseSinceToDate(sinceRaw?: string, now: Date = new Date()): Date {
  const input = (sinceRaw ?? "7d").trim();
  const relMatch = /^(\d+)([dh])$/i.exec(input);
  if (relMatch) {
    const amount = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    const ms = unit === "d" ? amount * 86_400_000 : amount * 3_600_000;
    return new Date(now.getTime() - ms);
  }
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid --since value "${input}". Use e.g. "7d", "24h", or "2026-12-01".`);
  }
  return parsed;
}

function sessionToRecord(project: string, s: SessionEntry): DigestRecord {
  const needsReviewItems = s.qa
    .filter((q) => q.needsReview && !q.skipped)
    .map((q) => {
      const target = q.file
        ? q.lines
          ? `${q.file}:${q.lines}${q.symbol ? `::${q.symbol}` : ""}`
          : `${q.file}${q.symbol ? `::${q.symbol}` : ""}`
        : q.symbol;
      return {
        ...(target ? { target } : {}),
        question: q.question,
        answer: q.answer,
      };
    });

  return {
    project,
    id: s.id,
    branch: s.branch,
    commitSha: s.commitSha,
    riskLevel: s.riskLevel,
    files: s.files ?? [],
    questionsCount: s.qa.length,
    skippedCount: s.qa.filter((q) => q.skipped).length,
    needsReviewItems,
    ...(s.issueUrl ? { url: s.issueUrl } : {}),
  };
}

export function loadLocalDigestRecords(dirPath: string): DigestRecord[] {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) return [];
  const entries = fs.readdirSync(resolved);
  const records: DigestRecord[] = [];

  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    if (name === "package.json" || name === "package-lock.json" || name === "tsconfig.json" || name.startsWith(".")) {
      continue;
    }
    const full = path.join(resolved, name);
    try {
      const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as Partial<ProjectLog>;
      if (!parsed || typeof parsed.project !== "string" || !Array.isArray(parsed.sessions)) {
        continue;
      }
      for (const s of parsed.sessions) {
        if (s && typeof s.id === "string" && Array.isArray(s.qa)) {
          records.push(sessionToRecord(parsed.project, s));
        }
      }
    } catch {
      // Skip non-Vinisa JSON files.
    }
  }

  return records;
}

export function loadJsonlDigestRecords(jsonlPath: string): DigestRecord[] {
  const resolved = path.resolve(jsonlPath);
  if (!fs.existsSync(resolved)) return [];
  const records: DigestRecord[] = [];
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
        records.push(sessionToRecord(parsed.project ?? "unknown", parsed as SessionEntry));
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
    records.push(sessionToRecord(project, session));
  }

  return records;
}

function parseNeedsReviewFromIssueBody(body: string): Array<{ question: string; answer: string }> {
  const items: Array<{ question: string; answer: string }> = [];
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes("**[Needs Review]**")) {
      const q = line.replace(/^\s*-\s*\*\*Q:\*\*\s*/, "").replace(/\s*\*\*\[Needs Review\]\*\*\s*$/, "").trim();
      const next = lines[i + 1] ?? "";
      const a = next.replace(/^\s*\*\*A:\*\*\s*/, "").trim();
      items.push({ question: q, answer: a });
    }
  }
  return items;
}

export async function fetchGitHubDigestRecords(
  repos: string[],
  options: {
    since: Date;
    label?: string;
    token?: string;
    baseApi?: string;
    timeoutMs?: number;
  }
): Promise<DigestRecord[]> {
  const baseApi = (options.baseApi || "https://api.github.com").replace(/\/+$/, "");
  const label = options.label || "vinisa";
  const timeoutMs = options.timeoutMs ?? 8000;
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "vinisa-cli",
  };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  const records: DigestRecord[] = [];
  const sinceIso = options.since.toISOString();

  for (const repo of repos) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${baseApi}/repos/${repo}/issues?labels=${encodeURIComponent(label)}&state=all&since=${encodeURIComponent(sinceIso)}&per_page=100`;
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) continue;
      const items = (await res.json()) as Array<{
        title?: string;
        html_url?: string;
        body?: string | null;
        created_at?: string;
        pull_request?: unknown;
      }>;
      if (!Array.isArray(items)) continue;

      for (const issue of items) {
        if (issue.pull_request) continue;
        const body = typeof issue.body === "string" ? issue.body : "";
        const tag = extractVinisaTag(body);
        const riskRaw = tag?.risk;
        const riskLevel: RiskLevel =
          riskRaw === "high" || riskRaw === "medium" || riskRaw === "low" ? riskRaw : "medium";

        records.push({
          project: repo,
          id: tag?.ts || issue.created_at || new Date().toISOString(),
          branch: "github",
          commitSha: tag?.commitSha || "unknown",
          riskLevel,
          files: Array.isArray(tag?.files) ? tag.files : [],
          questionsCount: typeof tag?.questions === "number" ? tag.questions : 0,
          skippedCount: typeof tag?.skipped === "number" ? tag.skipped : 0,
          needsReviewItems: parseNeedsReviewFromIssueBody(body),
          ...(issue.html_url ? { url: issue.html_url } : {}),
        });
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  return records;
}

export function buildDigestSummary(records: DigestRecord[], since: Date, now: Date = new Date()): DigestSummary {
  const filtered = records.filter((r) => {
    const ts = new Date(r.id).getTime();
    return Number.isNaN(ts) ? true : ts >= since.getTime();
  });

  const byProject = new Map<string, DigestRecord[]>();
  for (const rec of filtered) {
    const list = byProject.get(rec.project) ?? [];
    list.push(rec);
    byProject.set(rec.project, list);
  }

  const projects: ProjectDigestGroup[] = [];
  for (const [project, list] of byProject.entries()) {
    list.sort((a, b) => b.id.localeCompare(a.id));
    projects.push({
      project,
      totalSessions: list.length,
      highRiskCount: list.filter((r) => r.riskLevel === "high").length,
      mediumRiskCount: list.filter((r) => r.riskLevel === "medium").length,
      lowRiskCount: list.filter((r) => r.riskLevel === "low").length,
      needsReviewCount: list.reduce((sum, r) => sum + r.needsReviewItems.length, 0),
      skippedQuestionsCount: list.reduce((sum, r) => sum + r.skippedCount, 0),
      records: list,
    });
  }

  projects.sort((a, b) => b.needsReviewCount - a.needsReviewCount || b.highRiskCount - a.highRiskCount);

  return {
    sinceIso: since.toISOString(),
    generatedAt: now.toISOString(),
    totalProjects: projects.length,
    totalSessions: filtered.length,
    highRiskSessions: projects.reduce((sum, p) => sum + p.highRiskCount, 0),
    totalNeedsReview: projects.reduce((sum, p) => sum + p.needsReviewCount, 0),
    totalSkippedQuestions: projects.reduce((sum, p) => sum + p.skippedQuestionsCount, 0),
    projects,
  };
}

export function formatDigestMarkdown(summary: DigestSummary): string {
  const lines: string[] = [
    `# Vinisa Lead Digest (since ${summary.sinceIso.slice(0, 10)})`,
    "",
    `- **Projects:** ${summary.totalProjects} | **Sessions:** ${summary.totalSessions} | **High-Risk:** ${summary.highRiskSessions} | **Needs Review:** ${summary.totalNeedsReview} | **Skipped Qs:** ${summary.totalSkippedQuestions}`,
    "",
  ];

  if (summary.projects.length === 0) {
    lines.push("_No Vinisa sessions recorded in this window._");
    return lines.join("\n");
  }

  for (const p of summary.projects) {
    lines.push(
      `## ${p.project} (${p.totalSessions} session(s) — High: ${p.highRiskCount}, Needs Review: ${p.needsReviewCount})`
    );
    const triage = p.records.flatMap((r) =>
      r.needsReviewItems.map((item) => ({ ...item, commitSha: r.commitSha, url: r.url }))
    );

    if (triage.length > 0) {
      lines.push("### Needs Review Triage");
      for (const item of triage) {
        const ref = item.url ? `([link](${item.url}))` : `(\`${item.commitSha}\`)`;
        const target = item.target ? `\`${item.target}\` — ` : "";
        lines.push(`- ${target}${item.question} ${ref}`);
        if (item.answer) {
          lines.push(`  - Author note: ${item.answer}`);
        }
      }
    }

    const highRisk = p.records.filter((r) => r.riskLevel === "high");
    if (highRisk.length > 0) {
      lines.push("### High-Risk Changes");
      for (const r of highRisk) {
        const ref = r.url ? `[${r.commitSha}](${r.url})` : `\`${r.commitSha}\``;
        const files = r.files.slice(0, 3).map((f) => `\`${f}\``).join(", ") || "_none_";
        lines.push(`- ${ref} (${r.branch}) — ${files}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

export function formatDigestSlackPayload(summary: DigestSummary): { text: string; blocks: unknown[] } {
  const header = `Vinisa Digest (since ${summary.sinceIso.slice(0, 10)}): ${summary.totalSessions} session(s), ${summary.highRiskSessions} high-risk, ${summary.totalNeedsReview} needs-review`;
  const blocks: unknown[] = [
    {
      type: "header",
      text: { type: "plain_text", text: `Vinisa Lead Digest (since ${summary.sinceIso.slice(0, 10)})` },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Projects:* ${summary.totalProjects}  |  *Sessions:* ${summary.totalSessions}  |  *High-Risk:* ${summary.highRiskSessions}  |  *Needs Review:* ${summary.totalNeedsReview}`,
      },
    },
  ];

  for (const p of summary.projects) {
    const triageLines = p.records
      .flatMap((r) =>
        r.needsReviewItems.map((item) => {
          const link = r.url ? `<${r.url}|${r.commitSha}>` : `\`${r.commitSha}\``;
          return `• ${link}: ${item.question}`;
        })
      )
      .slice(0, 5);

    const body = [
      `*${p.project}* — ${p.totalSessions} session(s), ${p.highRiskCount} high-risk, ${p.needsReviewCount} needs-review`,
      ...(triageLines.length > 0 ? ["_Needs Review:_", ...triageLines] : []),
    ].join("\n");

    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: body },
    });
  }

  return { text: header, blocks };
}
