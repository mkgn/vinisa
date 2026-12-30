import type { RiskLevel } from "./types.js";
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
export declare function parseSinceToDate(sinceRaw?: string, now?: Date): Date;
export declare function loadLocalDigestRecords(dirPath: string): DigestRecord[];
export declare function loadJsonlDigestRecords(jsonlPath: string): DigestRecord[];
export declare function fetchGitHubDigestRecords(repos: string[], options: {
    since: Date;
    label?: string;
    token?: string;
    baseApi?: string;
    timeoutMs?: number;
}): Promise<DigestRecord[]>;
export declare function buildDigestSummary(records: DigestRecord[], since: Date, now?: Date): DigestSummary;
export declare function formatDigestMarkdown(summary: DigestSummary): string;
export declare function formatDigestSlackPayload(summary: DigestSummary): {
    text: string;
    blocks: unknown[];
};
