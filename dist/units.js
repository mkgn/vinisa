const UNIT_PATTERNS = [
    // TypeScript / JavaScript / C# / Java / PHP classes, interfaces, structs, enums
    { kind: "class", regex: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+|sealed\s+|public\s+|internal\s+|private\s+|protected\s+|partial\s+|static\s+)*class\s+([A-Z_$][A-Za-z0-9_$]*)/ },
    { kind: "interface", regex: /^\s*(?:export\s+)?(?:public\s+|internal\s+|private\s+|protected\s+)*interface\s+([A-Z_$][A-Za-z0-9_$]*)/ },
    { kind: "struct", regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:public\s+|internal\s+|private\s+|readonly\s+|record\s+)*struct\s+([A-Z_$][A-Za-z0-9_$]*)/ },
    { kind: "enum", regex: /^\s*(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:public\s+|internal\s+|private\s+)*enum\s+([A-Z_$][A-Za-z0-9_$]*)/ },
    // TS/JS functions & arrow-function exports
    { kind: "function", regex: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/ },
    { kind: "function", regex: /^\s*export\s+(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/ },
    // Python
    { kind: "class", regex: /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|:)/ },
    { kind: "function", regex: /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/ },
    // Go
    { kind: "method", regex: /^\s*func\s+\([^)]+\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/ },
    { kind: "function", regex: /^\s*func\s+([A-Za-z_][A-Za-z0-9_]*)\s*[\[(]/ },
    // Rust
    { kind: "function", regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/ },
    // C# / Java methods (public/private/protected/internal ... Name(...) )
    {
        kind: "method",
        regex: /^\s*(?:public|private|protected|internal)\s+(?:static\s+|async\s+|virtual\s+|override\s+|sealed\s+|abstract\s+)*(?:[A-Za-z0-9_<>,.?\[\]]+\s+)+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/,
    },
];
const IGNORED_METHOD_NAMES = new Set([
    "if",
    "for",
    "foreach",
    "while",
    "switch",
    "catch",
    "using",
    "lock",
    "return",
    "new",
]);
const HUNK_HEADER_REGEX = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/;
function isCommentLine(line) {
    const trimmed = line.trim();
    return (trimmed.startsWith("//") ||
        trimmed.startsWith("/*") ||
        trimmed.startsWith("*") ||
        trimmed.startsWith("#") ||
        trimmed.startsWith("--"));
}
export function extractAddedUnitsFromDiff(filePath, fileDiff) {
    if (!fileDiff)
        return [];
    const units = [];
    const seen = new Set();
    let currentNewLine = 0;
    for (const rawLine of fileDiff.split("\n")) {
        const hunkMatch = HUNK_HEADER_REGEX.exec(rawLine);
        if (hunkMatch) {
            currentNewLine = Number.parseInt(hunkMatch[1], 10) || 1;
            continue;
        }
        if (rawLine.startsWith("+++") || rawLine.startsWith("---"))
            continue;
        if (rawLine.startsWith("-"))
            continue;
        if (!rawLine.startsWith("+")) {
            if (currentNewLine > 0 && rawLine.startsWith(" ")) {
                currentNewLine += 1;
            }
            continue;
        }
        const lineNumber = currentNewLine > 0 ? currentNewLine : undefined;
        if (currentNewLine > 0) {
            currentNewLine += 1;
        }
        const codeLine = rawLine.slice(1);
        if (!codeLine.trim() || isCommentLine(codeLine))
            continue;
        for (const { kind, regex } of UNIT_PATTERNS) {
            const match = regex.exec(codeLine);
            if (!match)
                continue;
            const name = match[1];
            if (!name || IGNORED_METHOD_NAMES.has(name.toLowerCase()))
                break;
            const key = `${filePath}:${kind}:${name}`;
            if (seen.has(key))
                break;
            seen.add(key);
            units.push({
                kind,
                name,
                file: filePath,
                ...(lineNumber !== undefined ? { line: lineNumber } : {}),
                signature: codeLine.trim().slice(0, 140),
            });
            break;
        }
    }
    return units;
}
export function extractAddedUnits(fileDiffs, ignoredPaths, maxUnits = 25) {
    const all = [];
    for (const [filePath, diff] of fileDiffs.entries()) {
        if (ignoredPaths.has(filePath))
            continue;
        all.push(...extractAddedUnitsFromDiff(filePath, diff));
    }
    const totalAddedUnits = all.length;
    const truncated = totalAddedUnits > maxUnits;
    return {
        units: truncated ? all.slice(0, maxUnits) : all,
        totalAddedUnits,
        truncated,
    };
}
