import type { AdaptiveQuestionsConfig, CachedSkillRef, ConfigSource, PresetName, QuestionPlan, QuestionTier, ReceiptConfig, SkillLevel, SyncConfig } from "./types.js";
export declare const CONFIG_FILE_NAME = ".vinisa.json";
export declare const CURRENT_SCHEMA_VERSION = 1;
export declare const DEFAULT_ADAPTIVE_QUESTIONS: AdaptiveQuestionsConfig;
export declare const DEFAULT_CONFIG: ReceiptConfig;
export declare const VALID_SKILL_LEVELS: Set<SkillLevel>;
export declare function isAllowedRemoteUrl(rawUrl: string): boolean;
export declare function parseConfigObject(parsed: Record<string, unknown>, baseConfig?: ReceiptConfig): ReceiptConfig;
export interface QuestionBudgetMetrics {
    totalAddedUnits: number;
    highRiskFileCount: number;
    newFiles?: number;
    modifiedFiles?: number;
    effectiveAdditions?: number;
    layerCount?: number;
}
export interface QuestionBudgetResult {
    recommendedQuestions: number;
    activeCap: number;
    tier: QuestionTier;
    questionPlan: QuestionPlan;
    isMegaCommit: boolean;
    questionBreakdown: string;
}
export declare function computeQuestionBudget(config: ReceiptConfig, totalAddedUnitsOrMetrics: number | QuestionBudgetMetrics, highRiskFileCountArg?: number): QuestionBudgetResult;
export declare function resolveEffectiveSyncTargets(config: ReceiptConfig): Record<string, SyncConfig>;
export declare function resolveEffectiveSkillLevel(config: ReceiptConfig, cliOverride?: SkillLevel): SkillLevel | undefined;
export interface LoadedConfig {
    config: ReceiptConfig;
    source: ConfigSource;
    path?: string;
    extendsUrl?: string;
    lockedKeys?: string[];
    skillVersionHash?: string;
    remoteSkills?: CachedSkillRef[];
}
export declare function loadRepoConfig(repoPath: string, presetOverride?: PresetName): LoadedConfig;
export declare function loadRepoConfigWithExtends(repoPath: string, presetOverride?: PresetName): Promise<LoadedConfig>;
