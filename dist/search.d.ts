import type { RiskLevel } from "./types.js";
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
export declare function tokenizeQuery(query: string): string[];
export declare function loadLocalSearchables(dirPath: string): SearchableQa[];
export declare function loadJsonlSearchables(jsonlPath: string): SearchableQa[];
export declare function fetchGitHubSearchables(repos: string[], options?: {
    label?: string;
    token?: string;
    baseApi?: string;
    timeoutMs?: number;
}): Promise<SearchableQa[]>;
export declare function searchQaItems(items: SearchableQa[], query: string, options?: {
    project?: string;
    limit?: number;
}): SearchHit[];
export declare function formatSearchHits(hits: SearchHit[], query: string): string;
