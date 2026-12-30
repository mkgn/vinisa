import { parseSinceToDate } from "./digest.js";
import { completeLlmPrompt, type DetectedLlmProvider } from "./llm.js";
import type { SearchableQa } from "./search.js";

export type ComprehensionDepth = 0 | 1 | 2 | 3;

export const STANDARD_GAP_TAGS = [
  "needs-architecture-knowledge",
  "design-patterns",
  "concurrency",
  "security-auth",
  "sql-migrations",
  "error-handling",
  "os-native-apis",
  "performance",
  "testing-strategy",
  "domain-logic",
  "ai-delegation",
] as const;

export type GapTag = (typeof STANDARD_GAP_TAGS)[number];

const GAP_TAG_SET = new Set<string>(STANDARD_GAP_TAGS);

export interface AnalyzedQaItem {
  project: string;
  sessionId: string;
  commitSha: string;
  riskLevel: string;
  target: string;
  question: string;
  answer: string;
  needsReview: boolean;
  depth: ComprehensionDepth;
  gapTags: GapTag[];
  source: "heuristic" | "llm";
}

export interface GapTagStat {
  tag: GapTag;
  count: number;
  pct: number;
  sampleTargets: string[];
}

export interface ProjectSkillSummary {
  project: string;
  itemCount: number;
  averageDepth: number;
  needsReviewCount: number;
  topTags: GapTag[];
}

export interface SkillGapReport {
  sinceIso: string;
  generatedAt: string;
  mode: "heuristic" | "llm";
  llmProvider?: string;
  totalSessions: number;
  totalItems: number;
  averageDepth: number;
  depthDistribution: Record<ComprehensionDepth, number>;
  needsReviewCount: number;
  topGapTags: GapTagStat[];
  projects: ProjectSkillSummary[];
  recommendations: string[];
  items: AnalyzedQaItem[];
  note?: string;
}

const TAG_RULES: Array<{ tag: GapTag; pattern: RegExp }> = [
  {
    tag: "security-auth",
    pattern: /\b(auth|oauth|jwt|token|csrf|xss|sql\s*injection|sanitize|encrypt|secret|permission|role|rbac|allowanonymous|unauthorized|unauthenticated|forbidden|authorize|access\s*control|cors|webhook|signature)\b/i,
  },
  {
    tag: "concurrency",
    pattern: /\b(thread|async|await|race|deadlock|mutex|semaphore|lock|concurrent|parallel|atomic|idempoten|retry|queue)\b/i,
  },
  {
    tag: "sql-migrations",
    pattern: /\b(sql|migration|schema|index|foreign\s*key|transaction|postgres|sqlite|mysql|d1|query|ef\s*core|orm|rollback)\b/i,
  },
  {
    tag: "error-handling",
    pattern: /\b(exception|error|throw|catch|fallback|timeout|circuit\s*breaker|null|undefined|empty|fail\s*closed|propagat|status\s*code)\b/i,
  },
  {
    tag: "design-patterns",
    pattern: /\b(pattern|interface|factory|strategy|adapter|observer|singleton|di|dependency\s*injection|generic|reflection|abstraction|resolver)\b/i,
  },
  {
    tag: "needs-architecture-knowledge",
    pattern: /\b(architect|boundary|layer|module|service|controller|middleware|lifecycle|pipeline|coupling|contract|global\s*handler|context)\b/i,
  },
  {
    tag: "os-native-apis",
    pattern: /\b(win32|posix|symlink|junction|bash|powershell|cmd\.exe|mingw|file\s*system|process|signal|stdin|stdout|playwright|chromium)\b/i,
  },
  {
    tag: "performance",
    pattern: /\b(cache|memory|leak|cpu|latency|batch|pagination|n\+1|buffer|stream|limit|throttle|debounce|timeout)\b/i,
  },
  {
    tag: "testing-strategy",
    pattern: /\b(test|mock|stub|fixture|assert|integration|unit\s*test|e2e|coverage|regression)\b/i,
  },
  {
    tag: "ai-delegation",
    pattern: /\b(ai\s*generated|copilot\s*wrote|cursor\s*wrote|not\s*sure|unsure|don'?t\s*know|no\s*idea|need\s*to\s*check)\b/i,
  },
];

const RECOMMENDATION_MAP: Record<GapTag, string> = {
  "security-auth": "Run a 45-min secure coding session covering auth boundaries, input sanitization, and secret handling.",
  concurrency: "Walk through real async/locking commits from this window in a short concurrency & idempotency clinic.",
  "sql-migrations": "Pair on migration safety, indexing, and rollback checks before schema changes merge.",
  "error-handling": "Review failure-mode standards (fail-closed defaults, timeouts, global exception propagation).",
  "design-patterns": "Host a lightweight design-pattern walkthrough tied to new interfaces/adapters added in recent PRs.",
  "needs-architecture-knowledge": "Share a 1-page module-boundary diagram and walk through request flow end-to-end.",
  "os-native-apis": "Document platform edge cases (Windows/POSIX paths, subprocess execution, browser rendering).",
  performance: "Review caching, batching, and memory/resource disposal patterns on hot paths.",
  "testing-strategy": "Add a checklist for edge-case and regression tests on high-risk PRs.",
  "domain-logic": "Run a brief domain-knowledge sync with the tech lead or product owner for the affected module.",
  "ai-delegation": "Schedule low-pressure pairing on AI-generated sections flagged as needs-review.",
};

function formatItemTarget(item: SearchableQa): string {
  if (item.file) {
    return `${item.file}${item.lines ? `:${item.lines}` : ""}${item.symbol ? `::${item.symbol}` : ""}`;
  }
  return item.symbol || item.files[0] || item.project;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function classifyItemHeuristic(item: SearchableQa): AnalyzedQaItem {
  const combined = `${item.question}\n${item.answer}\n${item.file ?? ""}\n${item.symbol ?? ""}`;
  const answer = item.answer.trim();
  const words = countWords(answer);
  const unsureSignal = /\b(not\s*sure|unsure|don'?t\s*know|no\s*idea|need\s*to\s*check|haven'?t\s*checked)\b/i.test(answer);
  const mechanismSignal = /\b(because|so\s+that|prevents?|ensures?|throws?|returns?|checks?|validat|propagat|handles?|resolves?|fallback|before|after|when|if)\b/i.test(answer);
  const edgeTradeoffSignal = /\b(timeout|race|concurrent|duplicate|empty|null|invalid|unknown|fail\s*closed|rollback|retry|unauthorized|highest\s*permission|trade-?off|limitation|currently\s+set\s+to)\b/i.test(answer);

  let depth: ComprehensionDepth = 1;
  if (!answer || ((item.needsReview || unsureSignal) && words <= 12)) {
    depth = 0;
  } else if (item.needsReview || unsureSignal) {
    depth = 1;
  } else if (words >= 12 && mechanismSignal && edgeTradeoffSignal) {
    depth = 3;
  } else if (words >= 6 && mechanismSignal) {
    depth = 2;
  } else {
    depth = 1;
  }

  const tags: GapTag[] = [];
  for (const rule of TAG_RULES) {
    if (rule.pattern.test(combined)) {
      tags.push(rule.tag);
    }
    if (tags.length >= 3) break;
  }
  if (item.needsReview && !tags.includes("ai-delegation") && unsureSignal) {
    tags.push("ai-delegation");
  }
  if (tags.length === 0) {
    tags.push("domain-logic");
  }

  return {
    project: item.project,
    sessionId: item.sessionId,
    commitSha: item.commitSha,
    riskLevel: item.riskLevel,
    target: formatItemTarget(item),
    question: item.question,
    answer: item.answer,
    needsReview: Boolean(item.needsReview),
    depth,
    gapTags: tags.slice(0, 3),
    source: "heuristic",
  };
}

function extractJsonArray(raw: string): unknown[] | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function refineItemsWithLlm(
  items: AnalyzedQaItem[],
  provider: DetectedLlmProvider,
  batchSize = 15
): Promise<{ items: AnalyzedQaItem[]; refinedCount: number }> {
  const next = items.map((item) => ({ ...item }));
  let refinedCount = 0;

  const system = [
    "You are Vinisa Skill-Gap Analyzer for engineering teams (learning-first, non-punitive).",
    "For each numbered Q&A item, assign:",
    "- depth: 0 (skipped/unsure), 1 (surface restatement), 2 (mechanism understood), or 3 (edge-case/trade-off mastery).",
    `- tags: 1 to 2 standardized tags chosen ONLY from: ${STANDARD_GAP_TAGS.join(", ")}.`,
    'Return ONLY a JSON array like: [{"i":0,"depth":2,"tags":["error-handling"]}]. No prose.',
  ].join("\n");

  for (let offset = 0; offset < next.length; offset += batchSize) {
    const slice = next.slice(offset, offset + batchSize);
    const prompt = slice
      .map(
        (it, idx) =>
          `[${idx}] project=${it.project} target=${it.target} needsReview=${it.needsReview}\nQ: ${it.question}\nA: ${it.answer}`
      )
      .join("\n\n");

    const raw = await completeLlmPrompt(provider, system, prompt, 30000);
    const parsed = extractJsonArray(raw);
    if (!parsed) continue;

    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const r = row as { i?: unknown; depth?: unknown; tags?: unknown };
      if (typeof r.i !== "number" || !Number.isInteger(r.i) || r.i < 0 || r.i >= slice.length) continue;
      const targetItem = next[offset + r.i];
      if (typeof r.depth === "number" && r.depth >= 0 && r.depth <= 3) {
        targetItem.depth = Math.round(r.depth) as ComprehensionDepth;
      }
      if (Array.isArray(r.tags)) {
        const validTags = r.tags.filter(
          (t): t is GapTag => typeof t === "string" && GAP_TAG_SET.has(t)
        );
        if (validTags.length > 0) {
          targetItem.gapTags = validTags.slice(0, 3);
        }
      }
      targetItem.source = "llm";
      refinedCount += 1;
    }
  }

  return { items: next, refinedCount };
}

export function buildSkillGapReport(
  items: SearchableQa[],
  options: {
    since?: string | Date;
    now?: Date;
    project?: string;
    analyzedItems?: AnalyzedQaItem[];
    mode?: "heuristic" | "llm";
    llmProvider?: string;
    note?: string;
  } = {}
): SkillGapReport {
  const now = options.now ?? new Date();
  const sinceDate = options.since instanceof Date ? options.since : parseSinceToDate(options.since ?? "30d", now);
  const projectFilter = options.project?.trim().toLowerCase();

  const filteredRaw = items.filter((item) => {
    const ts = new Date(item.sessionId).getTime();
    if (Number.isFinite(ts) && ts < sinceDate.getTime()) return false;
    if (projectFilter && item.project.toLowerCase() !== projectFilter) return false;
    return true;
  });

  const analyzed = options.analyzedItems ?? filteredRaw.map(classifyItemHeuristic);
  const depthDistribution: Record<ComprehensionDepth, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  const sessionIds = new Set<string>();
  const tagMap = new Map<GapTag, { count: number; targets: Set<string> }>();
  const projectMap = new Map<
    string,
    { count: number; depthSum: number; needsReview: number; tagCounts: Map<GapTag, number> }
  >();

  let depthSum = 0;
  let needsReviewCount = 0;

  for (const item of analyzed) {
    sessionIds.add(`${item.project}:${item.sessionId}`);
    depthDistribution[item.depth] += 1;
    depthSum += item.depth;
    if (item.needsReview) needsReviewCount += 1;

    // Weight gap heat map more heavily toward lower-depth or needsReview items
    const isGap = item.needsReview || item.depth <= 1;
    for (const tag of item.gapTags) {
      const entry = tagMap.get(tag) ?? { count: 0, targets: new Set<string>() };
      if (isGap || tagMap.size === 0 || !entry.count) {
        entry.count += isGap ? 1 : 0;
      }
      if (isGap && entry.targets.size < 3) {
        entry.targets.add(item.target);
      }
      tagMap.set(tag, entry);
    }

    const pEntry = projectMap.get(item.project) ?? {
      count: 0,
      depthSum: 0,
      needsReview: 0,
      tagCounts: new Map<GapTag, number>(),
    };
    pEntry.count += 1;
    pEntry.depthSum += item.depth;
    if (item.needsReview) pEntry.needsReview += 1;
    for (const tag of item.gapTags) {
      pEntry.tagCounts.set(tag, (pEntry.tagCounts.get(tag) ?? 0) + (isGap ? 2 : 1));
    }
    projectMap.set(item.project, pEntry);
  }

  const gapDenominator = Math.max(
    1,
    Array.from(tagMap.values()).reduce((sum, v) => sum + v.count, 0)
  );
  const topGapTags: GapTagStat[] = Array.from(tagMap.entries())
    .filter(([, v]) => v.count > 0)
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([tag, v]) => ({
      tag,
      count: v.count,
      pct: Math.round((v.count / gapDenominator) * 100),
      sampleTargets: Array.from(v.targets),
    }));

  const projects: ProjectSkillSummary[] = Array.from(projectMap.entries())
    .sort((a, b) => b[1].needsReview - a[1].needsReview || a[0].localeCompare(b[0]))
    .map(([project, p]) => ({
      project,
      itemCount: p.count,
      averageDepth: Math.round((p.depthSum / Math.max(1, p.count)) * 100) / 100,
      needsReviewCount: p.needsReview,
      topTags: Array.from(p.tagCounts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([t]) => t),
    }));

  const recommendations = topGapTags
    .slice(0, 3)
    .map((stat) => `- **${stat.tag}** (${stat.pct}%): ${RECOMMENDATION_MAP[stat.tag]}`);

  return {
    sinceIso: sinceDate.toISOString(),
    generatedAt: now.toISOString(),
    mode: options.mode ?? "heuristic",
    ...(options.llmProvider ? { llmProvider: options.llmProvider } : {}),
    totalSessions: sessionIds.size,
    totalItems: analyzed.length,
    averageDepth: analyzed.length > 0 ? Math.round((depthSum / analyzed.length) * 100) / 100 : 0,
    depthDistribution,
    needsReviewCount,
    topGapTags,
    projects,
    recommendations,
    items: analyzed,
    ...(options.note ? { note: options.note } : {}),
  };
}

export function formatSkillGapMarkdown(report: SkillGapReport): string {
  const lines: string[] = [
    "# Vinisa Skill-Gap & Training Insights",
    "",
    `- **Window:** since \`${report.sinceIso.slice(0, 10)}\``,
    `- **Engine:** ${report.mode}${report.llmProvider ? ` (${report.llmProvider})` : ""}`,
    `- **Coverage:** ${report.totalSessions} session(s), ${report.totalItems} Q&A item(s)`,
    `- **Average Depth:** ${report.averageDepth.toFixed(2)} / 3.00`,
    `- **Needs Review:** ${report.needsReviewCount}`,
    `- **Depth Distribution:** D0=${report.depthDistribution[0]} | D1=${report.depthDistribution[1]} | D2=${report.depthDistribution[2]} | D3=${report.depthDistribution[3]}`,
  ];

  if (report.note) {
    lines.push(`- **Note:** ${report.note}`);
  }

  lines.push("", "## Team Skill Heat Map (Learning-First, Aggregated by Project & Topic Only — Never by Developer)");
  if (report.topGapTags.length === 0) {
    lines.push("- No skill gaps flagged in this window (all reviewed answers reached depth 2+).");
  } else {
    for (const stat of report.topGapTags) {
      const samples = stat.sampleTargets.length > 0 ? ` — e.g. \`${stat.sampleTargets.join("`, `")}\`` : "";
      lines.push(`- **${stat.tag}**: ${stat.count} gap(s) (${stat.pct}%)${samples}`);
    }
  }

  lines.push("", "## Project Breakdown");
  if (report.projects.length === 0) {
    lines.push("- No matching sessions found.");
  } else {
    lines.push("| Project | Q&As | Avg Depth | Needs Review | Focus Tags |");
    lines.push("| :--- | ---: | ---: | ---: | :--- |");
    for (const p of report.projects) {
      lines.push(
        `| ${p.project} | ${p.itemCount} | ${p.averageDepth.toFixed(2)} | ${p.needsReviewCount} | ${p.topTags.join(", ")} |`
      );
    }
  }

  if (report.recommendations.length > 0) {
    lines.push("", "## Suggested Training Sessions", ...report.recommendations);
  }

  return lines.join("\n");
}
