import type { CachedSkillRef, FileRisk, StackPackRef } from "./types.js";
export interface StackPackDefinition {
    id: string;
    title: string;
    repoMarkers: RegExp[];
    filePatterns: RegExp[];
    noisePatterns: RegExp[];
    layerRules: Array<{
        layer: string;
        pattern: RegExp;
    }>;
    markdown: string;
}
export declare const STACK_PACKS_DIR: string;
export declare const BUILTIN_STACKS: StackPackDefinition[];
export declare const STACK_BY_ID: Map<string, StackPackDefinition>;
export declare function getStackPack(id: string): StackPackDefinition | undefined;
export declare function detectRepoStacks(repoPath: string): string[];
export declare function matchDiffStacks(repoPath: string, activeFiles: FileRisk[], configuredStacks?: string[], remoteSkills?: CachedSkillRef[]): StackPackRef[];
export declare function installStackPacks(repoPath: string, stackIds: string[], overwrite?: boolean): Array<{
    file: string;
    status: "created" | "updated" | "kept";
}>;
export declare function injectInlineStackBlocks(skillMarkdown: string, stackIds: string[]): string;
