import type { ScanResult } from "./types.js";
export interface ParsedWalkthroughTag {
    version: number;
    mode?: string;
    diffHash?: string;
    risk?: string;
    commitSha?: string;
    files?: string[];
    questions?: number;
    skipped?: number;
    needsReview?: number;
    ts?: string;
}
export interface CiCheckResult {
    ok: boolean;
    mode: "warn" | "require";
    status: "pass" | "warn" | "fail";
    message: string;
    needsReviewCount: number;
    tag?: ParsedWalkthroughTag;
}
export declare function extractVinisaTag(text: string): ParsedWalkthroughTag | null;
export declare function readPrBodyFromGitHubEvent(eventPath?: string): string;
export declare function evaluateCiCheck(scan: ScanResult, prBody: string, mode?: "warn" | "require"): CiCheckResult;
