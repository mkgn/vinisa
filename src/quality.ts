import type { QaPair } from "./types.js";

const GENERIC_ANSWERS = new Set([
  "ok",
  "okay",
  "yes",
  "no",
  "done",
  "lgtm",
  "fixed",
  "handled",
  "works",
  "tested",
  "looks good",
  "all good",
  "handled edge cases",
  "no issues",
  "n/a",
  "na",
]);

const AI_BOILERPLATE_PATTERNS: RegExp[] = [
  /\bin summary,?\b/i,
  /\bit is important to note\b/i,
  /\bcomprehensive solution\b/i,
  /\bdelves? into\b/i,
  /\bleverag(?:e|ing)\b/i,
  /\bseamlessly\b/i,
  /\brobust(?:ly)?\b/i,
];

export interface QualityCheckResult {
  wordCount: number;
  error?: string;
  warning?: string;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function evaluateAnswerQuality(
  pair: Pick<QaPair, "answer" | "skipped" | "needsReview" | "disputed">,
  force = false
): QualityCheckResult {
  if (pair.skipped) {
    return { wordCount: 0 };
  }

  const trimmed = pair.answer.trim();
  const wordCount = countWords(trimmed);

  if (pair.needsReview || pair.disputed) {
    return { wordCount };
  }

  const normalized = trimmed.toLowerCase().replace(/[.!?]+$/g, "").trim();
  if (!force && (trimmed.length < 15 || GENERIC_ANSWERS.has(normalized))) {
    return {
      wordCount,
      error: `Answer "${trimmed}" is too brief or generic. Explain in 1–2 sentences in your own words, set "needsReview": true if unsure, or pass --force.`,
    };
  }

  const looksLikeBulletEssay = (trimmed.match(/(?:^|\n)\s*[-*]\s+/g) ?? []).length >= 3;
  const hasAiBoilerplate = AI_BOILERPLATE_PATTERNS.some((re) => re.test(trimmed));

  if (wordCount > 120 || looksLikeBulletEssay || hasAiBoilerplate) {
    return {
      wordCount,
      warning: `Answer looks verbose or AI-styled (${wordCount} words). Tip: keep answers to 1–2 sentences in your own words, or mark "needsReview": true.`,
    };
  }

  return { wordCount };
}
