import type { RiskLevel, SessionEntry, SyncConfig } from "./types.js";
export interface SyncOutcome {
    attempted: boolean;
    ok: boolean;
    skipped?: boolean;
    action?: "created" | "updated";
    reason?: string;
    target?: string;
    issueNumber?: number;
    error?: string;
}
export interface SyncOptions {
    allowedSyncRepos?: string[];
}
export interface SyncContext {
    project: string;
    repoPath: string;
    session: SessionEntry;
    config: SyncConfig;
    options: SyncOptions;
}
export interface SyncAdapter {
    id: string;
    validate(config: SyncConfig): string | null;
    push(ctx: SyncContext): Promise<SyncOutcome>;
}
export interface FlatSessionRow {
    sessionId: string;
    timestamp: string;
    project: string;
    tabName: string;
    repoPath: string;
    branch: string;
    commitSha: string;
    diffHash: string;
    riskLevel: RiskLevel;
    mode: string;
    file: string;
    lines: string;
    symbol: string;
    question: string;
    answer: string;
    skipped: boolean;
    needsReview: boolean;
    wordCount: number;
    skillLevel: string;
}
export declare function flattenSessionRows(project: string, repoPath: string, session: SessionEntry, tabName?: string): FlatSessionRow[];
export declare function parseGitHubRepoFromRemote(remoteUrl: string): string | null;
export declare function registerSyncAdapter(adapter: SyncAdapter): void;
export declare function getSyncAdapter(type: string): SyncAdapter | undefined;
export declare function syncSession(project: string, repoPath: string, session: SessionEntry, syncConfig: SyncConfig, options?: SyncOptions): Promise<SyncOutcome>;
export interface AdapterTestResult {
    ok: boolean;
    adapter: string;
    target?: string;
    message: string;
    error?: string;
}
export declare function testSyncAdapter(repoPath: string, syncConfig: SyncConfig, options?: SyncOptions): Promise<AdapterTestResult>;
export declare function syncSessionTargets(project: string, repoPath: string, session: SessionEntry, targets: Record<string, SyncConfig>, options?: SyncOptions): Promise<Record<string, SyncOutcome>>;
export interface MultiAdapterTestResult {
    ok: boolean;
    results: Array<AdapterTestResult & {
        id: string;
    }>;
}
export declare function testSyncTargets(repoPath: string, targets: Record<string, SyncConfig>, options?: SyncOptions): Promise<MultiAdapterTestResult>;
