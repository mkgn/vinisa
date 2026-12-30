import type { RiskLevel } from "./types.js";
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
export declare function loadLocalReportSessions(dirPath: string, redactTerms?: string[]): ReportSessionItem[];
export declare function loadJsonlReportSessions(jsonlPath: string, redactTerms?: string[]): ReportSessionItem[];
export declare function fetchGitHubReportSessions(repos: string[], options: {
    since: Date;
    label?: string;
    token?: string;
    baseApi?: string;
    timeoutMs?: number;
    redactTerms?: string[];
}): Promise<ReportSessionItem[]>;
export declare function buildDeliveryReport(sessions: ReportSessionItem[], options: {
    since: Date;
    project?: string;
    title?: string;
    now?: Date;
}): DeliveryReportSummary;
export declare function formatDeliveryReportMarkdown(report: DeliveryReportSummary): string;
export declare function formatDeliveryReportHtml(report: DeliveryReportSummary): string;
