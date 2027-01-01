import type { ProjectLog, SessionEntry } from "./types.js";
export declare function sanitizeFileName(projectName: string): string;
export declare function getLogFilePath(projectName: string, outDir?: string, repoPath?: string): string;
export declare function loadProjectLog(projectName: string, repoPath: string, outDir?: string): ProjectLog;
export declare function findSessionByDiffHash(projectName: string, repoPath: string, diffHash: string, outDir?: string): SessionEntry | null;
export declare function appendSession(projectName: string, repoPath: string, session: SessionEntry, outDir?: string): string;
export declare function updateSessionTargetResult(projectName: string, repoPath: string, sessionId: string, targetId: string, status: {
    synced: boolean;
    syncedAt?: string;
    error?: string;
    issueNumber?: number;
    issueUrl?: string;
}, outDir?: string): boolean;
export declare function formatWalkthroughMarkdown(session: SessionEntry): string;
export declare function mergeWalkthroughIntoBody(existingBody: string, walkthroughMarkdown: string): string;
