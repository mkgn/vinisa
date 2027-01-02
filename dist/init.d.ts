import { type HookResult } from "./hook.js";
import type { PresetName } from "./types.js";
export interface InitOptions {
    repoPath: string;
    preset?: PresetName;
    fromUrl?: string;
    runner?: string;
    allIdes?: boolean;
    force?: boolean;
    skillsOnly?: boolean;
    stacks?: string[];
    inlineStacks?: boolean;
}
export interface InitFileOutcome {
    file: string;
    status: "created" | "updated" | "kept";
}
export interface InitResult {
    repoPath: string;
    preset: PresetName;
    fromUrl?: string;
    remoteSkillFetched?: boolean;
    files: InitFileOutcome[];
}
export declare function initRepository(options: InitOptions): Promise<InitResult>;
export interface UpgradeResult {
    repoPath: string;
    configMigration: "migrated" | "up-to-date" | "not-found";
    configChanges: string[];
    files: InitFileOutcome[];
    hooks: HookResult[];
}
export declare function upgradeRepository(options: {
    repoPath: string;
    fromUrl?: string;
    runner?: string;
    allIdes?: boolean;
    stacks?: string[];
    inlineStacks?: boolean;
}): Promise<UpgradeResult>;
