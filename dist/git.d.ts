import { type LoadedConfig } from "./config.js";
import type { PerCommitScanResult, ScanResult, SkillLevel } from "./types.js";
export interface ScanOptions {
    repoPath: string;
    staged?: boolean;
    last?: boolean;
    commit?: string;
    baseBranch?: string;
    maxFiles?: number;
    maxDiffChars?: number;
    preloadedConfig?: LoadedConfig;
    skillLevelOverride?: SkillLevel;
}
export declare function getGitRoot(targetPath: string): string;
export declare function getProjectName(repoRoot: string, configProject?: string): string;
export declare function assertSafeGitRef(ref: string, label: string): string;
export declare function scanRepository(options: ScanOptions): ScanResult;
export interface PerCommitScanOptions {
    repoPath: string;
    baseBranch?: string;
    maxFiles?: number;
    maxDiffChars?: number;
    preloadedConfig?: LoadedConfig;
    skillLevelOverride?: SkillLevel;
    outDir?: string;
    force?: boolean;
}
export declare function scanRepositoryPerCommit(options: PerCommitScanOptions): PerCommitScanResult;
