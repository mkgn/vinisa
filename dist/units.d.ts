import type { CodeUnit } from "./types.js";
export declare function extractAddedUnitsFromDiff(filePath: string, fileDiff: string): CodeUnit[];
export declare function extractAddedUnits(fileDiffs: Map<string, string>, ignoredPaths: Set<string>, maxUnits?: number): {
    units: CodeUnit[];
    totalAddedUnits: number;
    truncated: boolean;
};
