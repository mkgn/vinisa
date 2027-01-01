import type { PresetName, ReceiptConfig } from "./types.js";
export declare const PRESET_NAMES: Set<PresetName>;
export declare const DEFAULT_CLI_RUNNER = "npx --yes vinisa-cli";
export declare function getPresetConfig(preset: PresetName): ReceiptConfig;
export declare function buildDefaultSkillMd(runner?: string): string;
export declare function buildCursorRuleMdc(runner?: string): string;
export declare function buildAgentsSnippet(runner?: string): string;
export declare function buildCopilotInstructionsSnippet(runner?: string): string;
