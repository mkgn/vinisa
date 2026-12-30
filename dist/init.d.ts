import type { PresetName } from "./types.js";
export interface InitOptions {
    repoPath: string;
    preset?: PresetName;
    fromUrl?: string;
    runner?: string;
    allIdes?: boolean;
    force?: boolean;
    skillsOnly?: boolean;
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
