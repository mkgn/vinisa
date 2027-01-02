export type RiskLevel = "high" | "medium" | "low";
export type CodeUnitKind = "class" | "interface" | "struct" | "enum" | "function" | "method";
export interface CodeUnit {
    kind: CodeUnitKind;
    name: string;
    file: string;
    line?: number;
    signature: string;
}
export type DiffSource = "staged" | "commit" | "last-commit" | "branch" | "working-tree";
export type SessionMode = "agent-skill" | "local-llm" | "byok" | "manual";
export type SyncType = "local" | "jsonl" | "http" | "github-issue";
export type SyncPayloadFormat = "nested" | "flat";
export type QuestionMode = "fixed" | "adaptive";
export type QuestionTier = "small" | "medium" | "heavy";
export type FileStatus = "A" | "M" | "D" | "R";
export interface QuestionPlan {
    architecture: number;
    riskDeepDive: number;
    spotCheck: number;
}
export type PresetName = "lite" | "standard" | "strict";
export type ScopeMode = "branch" | "per-commit";
export type SkillLevel = "intern" | "junior" | "mid" | "senior";
export interface AdaptiveQuestionsConfig {
    base: number;
    perNewUnits: number;
    perHighRiskFile: number;
    min: number;
    perNewFiles?: number;
    perModifiedFiles?: number;
    churnTiers?: number[];
    layerSpreadMax?: number;
    softMax?: number;
    hardMax?: number;
    megaCommitFiles?: number;
    megaCommitChurn?: number;
}
export interface SyncConfig {
    type: SyncType;
    payloadFormat?: SyncPayloadFormat;
    endpoint?: string;
    tokenEnv?: string;
    jsonlPath?: string;
    timeoutMs?: number;
    repo?: string;
    labels?: string[];
    minRiskToSync?: RiskLevel;
    tabName?: string;
}
export interface SyncTargetStatus {
    synced: boolean;
    syncedAt?: string;
    error?: string;
    issueNumber?: number;
    issueUrl?: string;
}
export interface ReceiptConfig {
    schemaVersion?: number;
    extends?: string;
    policyCacheTtlSec?: number;
    lockedKeys?: string[];
    project?: string;
    baseBranch?: string;
    scopeMode: ScopeMode;
    maxCommitsPerScan: number;
    skillLevel?: SkillLevel;
    questionMode: QuestionMode;
    maxQuestions: number;
    adaptiveQuestions: AdaptiveQuestionsConfig;
    maxFiles: number;
    maxChangedFiles: number;
    maxDiffChars: number;
    minChurnToTrigger: number;
    highRiskPaths: string[];
    ignorePaths: string[];
    redactTerms: string[];
    allowedSyncRepos: string[];
    skipAllowed: boolean;
    stacks?: string[];
    syncTargets?: Record<string, SyncConfig>;
}
export interface FileRisk {
    path: string;
    additions: number;
    deletions: number;
    score: number;
    level: RiskLevel;
    reasons: string[];
    ignored: boolean;
    status?: FileStatus;
    layer?: string;
}
export type ConfigSource = "default" | ".vinisa.json" | "remote+local" | "remote-cached" | "preset";
export interface RemoteSkillOverride {
    id: string;
    content: string;
    versionHash?: string;
}
export interface CachedSkillRef {
    id: string;
    path: string;
    versionHash?: string;
}
export interface StackPackRef {
    id: string;
    path: string;
    source: "local" | "remote";
    matchedFiles: string[];
}
export interface ScanResult {
    project: string;
    repoPath: string;
    branch: string;
    commitSha: string;
    diffSource: DiffSource;
    diffRange: string;
    diffHash: string;
    riskLevel: RiskLevel;
    totalAdditions: number;
    totalDeletions: number;
    totalChangedFiles: number;
    truncatedChangedFiles?: boolean;
    changedFiles: FileRisk[];
    topFiles: FileRisk[];
    addedUnits: CodeUnit[];
    totalAddedUnits: number;
    truncatedAddedUnits?: boolean;
    commitMessages: string[];
    diffPreview: string;
    redactionCount: number;
    skippedLowRisk: boolean;
    skipReason?: string;
    alreadyAnswered?: boolean;
    cachedSessionId?: string;
    warning?: string;
    policy: {
        configSource: ConfigSource;
        extendsUrl?: string;
        lockedKeys?: string[];
        skillVersionHash?: string;
        remoteSkills?: CachedSkillRef[];
        activeStacks?: StackPackRef[];
        scopeMode: ScopeMode;
        skillLevel?: SkillLevel;
        questionMode: QuestionMode;
        tier?: QuestionTier;
        recommendedQuestions: number;
        maxQuestions: number;
        questionPlan?: QuestionPlan;
        isMegaCommit?: boolean;
        questionBreakdown: string;
        skipAllowed: boolean;
        minChurnToTrigger: number;
        syncTargets: string[];
    };
}
export interface PerCommitScanResult {
    mode: "per-commit";
    project: string;
    repoPath: string;
    branch: string;
    range: string;
    totalCommitsScanned: number;
    skippedLowRiskCount: number;
    alreadyAnsweredCount: number;
    pendingCount: number;
    truncatedCommits?: boolean;
    pendingCommits: ScanResult[];
    policy: ScanResult["policy"];
}
export interface QaPair {
    question: string;
    answer: string;
    skipped?: boolean;
    needsReview?: boolean;
    disputed?: boolean;
    disputeReason?: string;
    wordCount?: number;
    symbol?: string;
    file?: string;
    lines?: string;
}
export interface SessionEntry {
    id: string;
    mode: SessionMode;
    branch: string;
    commitSha: string;
    diffSource: DiffSource;
    diffRange: string;
    diffHash: string;
    riskLevel: RiskLevel;
    skillLevel?: SkillLevel;
    configSource?: ConfigSource;
    skillVersionHash?: string;
    files: string[];
    model?: string;
    qa: QaPair[];
    synced?: boolean;
    syncedAt?: string;
    syncError?: string;
    issueNumber?: number;
    issueUrl?: string;
    syncResults?: Record<string, SyncTargetStatus>;
}
export interface ProjectLog {
    project: string;
    repoPath: string;
    sessions: SessionEntry[];
}
