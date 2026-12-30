import fs from "node:fs";
import path from "node:path";
import { extractVinisaTag } from "./ci.js";
import type { ProjectLog, RiskLevel, SessionEntry } from "./types.js";

export interface SearchableQa {
  project: string;
  sessionId: string;
  branch: string;
  commitSha: string;
  riskLevel: RiskLevel;
  files: string[];
  file?: string;
  lines?: string;
  symbol?: string;
  question: string;
  answer: string;
  needsReview?: boolean;
  url?: string;
}

export interface SearchHit extends SearchableQa {
  score: number;
  matchedTerms: string[];
}

const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "to",
  "in",
  "for",
  "on",
  "with",
  "is",
  "are",
  "was",
  "were",
  "be",
  "do",
  "does",
  "did",
  "we",
  "i",
  "you",
  "it",
  "this",
  "that",
  "why",
  "how",
  "what",
  "when",
  "where",
]);

export function tokenizeQuery(query: string): string[] {
  const raw = query
    .toLowerCase()
    .split(/[^a-z0-9_./:-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const filtered = raw.filter((t) => !STOPWORDS.has(t));
  const tokens = filtered.length > 0 ? filtered : raw;
  return Array.from(new Set(tokens));
}

function sessionToSearchables(project: string, s: SessionEntry): SearchableQa[] {
  const out: SearchableQa[] = [];
  for (const q of s.qa) {
    if (q.skipped) continue;
    out.push({
      project,
      sessionId: s.id,
      branch: s.branch,
      commitSha: s.commitSha,
      riskLevel: s.riskLevel,
      files: s.files ?? [],
      ...(q.file ? { file: q.file } : {}),
      ...(q.lines ? { lines: q.lines } : {}),
      ...(q.symbol ? { symbol: q.symbol } : {}),
      question: q.question,
      answer: q.answer,
      ...(q.needsReview ? { needsReview: true } : {}),
      ...(s.issueUrl ? { url: s.issueUrl } : {}),
    });
  }
  return out;
}

export function loadLocalSearchables(dirPath: string): SearchableQa[] {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) return [];
  const entries = fs.readdirSync(resolved);
  const items: SearchableQa[] = [];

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
          items.push(...sessionToSearchables(parsed.project, s));
        }
      }
    } catch {
      // Skip non-Vinisa JSON files.
    }
  }
  return items;
}

export function loadJsonlSearchables(jsonlPath: string): SearchableQa[] {
  const resolved = path.resolve(jsonlPath);
  if (!fs.existsSync(resolved)) return [];
  const items: SearchableQa[] = [];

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
      };
      if (parsed && typeof parsed.id === "string" && Array.isArray(parsed.qa)) {
        items.push(...sessionToSearchables(parsed.project ?? "unknown", parsed as SessionEntry));
      } else if (
        parsed &&
        typeof parsed.question === "string" &&
        typeof parsed.answer === "string" &&
        !parsed.skipped
      ) {
        items.push({
          project: parsed.project ?? "unknown",
          sessionId: parsed.sessionId ?? "",
          branch: parsed.branch ?? "",
          commitSha: parsed.commitSha ?? "",
          riskLevel: (parsed.riskLevel ?? "low") as RiskLevel,
          files: parsed.file ? [parsed.file] : [],
          ...(parsed.file ? { file: parsed.file } : {}),
          ...(parsed.lines ? { lines: parsed.lines } : {}),
          ...(parsed.symbol ? { symbol: parsed.symbol } : {}),
          question: parsed.question,
          answer: parsed.answer,
          ...(parsed.needsReview ? { needsReview: true } : {}),
        });
      }
    } catch {
      // Skip malformed line.
    }
  }
  return items;
}

function parseIssueQaBlocks(body: string): Array<{
  file?: string;
  lines?: string;
  symbol?: string;
  question: string;
  answer: string;
  needsReview?: boolean;
}> {
  const results: Array<{
    file?: string;
    lines?: string;
    symbol?: string;
    question: string;
    answer: string;
    needsReview?: boolean;
  }> = [];

  const rows = body.split(/\r?\n/);
  for (let i = 0; i < rows.length; i += 1) {
    const line = rows[i];
    if (!/^\s*-\s*\*\*Q:\*\*/.test(line)) continue;

    let qText = line.replace(/^\s*-\s*\*\*Q:\*\*\s*/, "").trim();
    const needsReview = qText.includes("**[Needs Review]**");
    qText = qText.replace(/\s*\*\*\[Needs Review\]\*\*\s*$/, "").trim();

    let file: string | undefined;
    let lines: string | undefined;
    let symbol: string | undefined;
    const targetMatch = /^`([^`]+)`\s*—\s*(.+)$/.exec(qText);
    if (targetMatch) {
      const ref = targetMatch[1];
      qText = targetMatch[2].trim();
      const [filePart, symPart] = ref.split("::");
      if (symPart) symbol = symPart;
      if (filePart) {
        const colonIdx = filePart.lastIndexOf(":");
        if (colonIdx > 0 && /^\d+(?:-\d+)?$/.test(filePart.slice(colonIdx + 1))) {
          file = filePart.slice(0, colonIdx);
          lines = filePart.slice(colonIdx + 1);
        } else {
          file = filePart;
        }
      }
    }

    const nextLine = rows[i + 1] ?? "";
    const answer = /^\s*\*\*A:\*\*/.test(nextLine)
      ? nextLine.replace(/^\s*\*\*A:\*\*\s*/, "").trim()
      : "";

    results.push({
      ...(file ? { file } : {}),
      ...(lines ? { lines } : {}),
      ...(symbol ? { symbol } : {}),
      question: qText,
      answer,
      ...(needsReview ? { needsReview: true } : {}),
    });
  }

  return results;
}

export async function fetchGitHubSearchables(
  repos: string[],
  options: { label?: string; token?: string; baseApi?: string; timeoutMs?: number } = {}
): Promise<SearchableQa[]> {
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

  const items: SearchableQa[] = [];
  for (const repo of repos) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${baseApi}/repos/${repo}/issues?labels=${encodeURIComponent(label)}&state=all&per_page=100`;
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
        const qaBlocks = parseIssueQaBlocks(body);

        for (const qa of qaBlocks) {
          items.push({
            project: repo,
            sessionId: tag?.ts || issue.created_at || new Date().toISOString(),
            branch: "github",
            commitSha: tag?.commitSha || "unknown",
            riskLevel,
            files: Array.isArray(tag?.files) ? tag.files : [],
            ...qa,
            ...(issue.html_url ? { url: issue.html_url } : {}),
          });
        }
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  return items;
}

export function searchQaItems(
  items: SearchableQa[],
  query: string,
  options: { project?: string; limit?: number } = {}
): SearchHit[] {
  const limit = options.limit ?? 8;
  const tokens = tokenizeQuery(query);
  const phrase = query.trim().toLowerCase();
  const projectFilter = options.project?.trim().toLowerCase();

  const hits: SearchHit[] = [];

  for (const item of items) {
    if (projectFilter && item.project.toLowerCase() !== projectFilter) {
      continue;
    }

    const symbolLower = (item.symbol ?? "").toLowerCase();
    const fileLower = [item.file ?? "", ...item.files].join(" ").toLowerCase();
    const qLower = item.question.toLowerCase();
    const aLower = item.answer.toLowerCase();
    const metaLower = `${item.project} ${item.branch} ${item.commitSha}`.toLowerCase();

    let score = 0;
    const matchedTerms: string[] = [];

    for (const term of tokens) {
      let termScore = 0;
      if (symbolLower && symbolLower.includes(term)) termScore += 10;
      if (fileLower.includes(term)) termScore += 8;
      if (aLower.includes(term)) termScore += 6;
      if (qLower.includes(term)) termScore += 5;
      if (metaLower.includes(term)) termScore += 4;

      if (termScore > 0) {
        score += termScore;
        matchedTerms.push(term);
      }
    }

    if (phrase.length >= 3 && (qLower.includes(phrase) || aLower.includes(phrase))) {
      score += 8;
    }

    if (score > 0) {
      hits.push({
        ...item,
        score,
        matchedTerms,
      });
    }
  }

  hits.sort((a, b) => b.score - a.score || b.sessionId.localeCompare(a.sessionId));
  return hits.slice(0, Math.max(1, limit));
}

export function formatSearchHits(hits: SearchHit[], query: string): string {
  if (hits.length === 0) {
    return `No Vinisa Q&A decisions matched "${query}".`;
  }

  const lines: string[] = [`Found ${hits.length} decision(s) for "${query}":`, ""];
  for (const hit of hits) {
    const target = hit.file
      ? `${hit.file}${hit.lines ? `:${hit.lines}` : ""}${hit.symbol ? `::${hit.symbol}` : ""}`
      : hit.symbol || hit.files[0] || hit.project;
    const review = hit.needsReview ? " [Needs Review]" : "";
    const ref = hit.url ? ` (${hit.url})` : "";
    lines.push(`[score=${hit.score}] ${hit.project} ${hit.branch}@${hit.commitSha} — ${target}${review}${ref}`);
    lines.push(`  Q: ${hit.question}`);
    lines.push(`  A: ${hit.answer}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}
