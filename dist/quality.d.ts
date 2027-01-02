import type { QaPair } from "./types.js";
export interface QualityCheckResult {
    wordCount: number;
    error?: string;
    warning?: string;
}
export declare function countWords(text: string): number;
export declare function evaluateAnswerQuality(pair: Pick<QaPair, "answer" | "skipped" | "needsReview" | "disputed">, force?: boolean): QualityCheckResult;
