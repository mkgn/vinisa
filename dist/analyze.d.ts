import { type DetectedLlmProvider } from "./llm.js";
import type { SearchableQa } from "./search.js";
export type ComprehensionDepth = 0 | 1 | 2 | 3;
export declare const STANDARD_GAP_TAGS: readonly ["needs-architecture-knowledge", "design-patterns", "concurrency", "security-auth", "sql-migrations", "error-handling", "os-native-apis", "performance", "testing-strategy", "domain-logic", "ai-delegation"];
export type GapTag = (typeof STANDARD_GAP_TAGS)[number];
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
export declare function countWords(text: string): number;
export declare function classifyItemHeuristic(item: SearchableQa): AnalyzedQaItem;
export declare function refineItemsWithLlm(items: AnalyzedQaItem[], provider: DetectedLlmProvider, batchSize?: number): Promise<{
    items: AnalyzedQaItem[];
    refinedCount: number;
}>;
export declare function buildSkillGapReport(items: SearchableQa[], options?: {
    since?: string | Date;
    now?: Date;
    project?: string;
    analyzedItems?: AnalyzedQaItem[];
    mode?: "heuristic" | "llm";
    llmProvider?: string;
    note?: string;
}): SkillGapReport;
export declare function formatSkillGapMarkdown(report: SkillGapReport): string;
