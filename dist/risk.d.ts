import type { FileRisk, RiskLevel } from "./types.js";
export interface RiskRuleOptions {
    highRiskPaths?: string[];
    ignorePaths?: string[];
}
export declare function globToRegExp(glob: string): RegExp;
export declare function isIgnoredPath(filePath: string, customIgnore?: string[]): boolean;
export declare function scoreFileRisk(filePath: string, additions: number, deletions: number, fileDiff: string, rules?: RiskRuleOptions): FileRisk;
export declare function scoreToLevel(score: number): RiskLevel;
export declare function computeOverallRisk(files: FileRisk[]): RiskLevel;
