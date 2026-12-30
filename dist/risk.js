const IGNORED_PATTERNS = [
    /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|composer\.lock)$/i,
    /\.(?:md|mdx|txt|png|jpg|jpeg|gif|webp|svg|ico|pdf|woff2?|ttf|eot|map)$/i,
    /(?:^|\/)(?:dist|build|coverage|node_modules|\.next|out)\//i,
];
const PATH_RULES = [
    { regex: /(?:^|\/)(?:auth|login|logout|session|oauth|jwt|rbac|acl|permission|policy)(?:\/|\.|-|_)/i, weight: 45, reason: "auth/permissions path" },
    { regex: /(?:^|\/)(?:billing|payment|invoice|stripe|checkout|ledger|wallet|pricing|tax|refund)(?:\/|\.|-|_)/i, weight: 45, reason: "billing/financial path" },
    { regex: /(?:^|\/)(?:migrations?|schema|prisma|sql|drizzle)(?:\/|\.|-|_)/i, weight: 40, reason: "database/migration path" },
    { regex: /(?:^|\/)(?:crypto|security|secret|token|key|encrypt|webhook)(?:\/|\.|-|_)/i, weight: 35, reason: "security/crypto path" },
    { regex: /(?:^|\/)(?:infra|terraform|k8s|kubernetes|helm|docker|workflows?|nginx)(?:\/|\.|-|_)/i, weight: 30, reason: "infrastructure/config path" },
    { regex: /\.sql$/i, weight: 35, reason: "SQL file" },
    { regex: /(?:^|\/)(?:\.env|Dockerfile|docker-compose)/i, weight: 25, reason: "runtime/env config" },
    { regex: /(?:^|\/)(?:api|routes?|controllers?|handlers?|middleware|services?)(?:\/|\.|-|_)/i, weight: 20, reason: "core backend logic" },
];
const DIFF_RULES = [
    { regex: /\b(?:DROP\s+TABLE|ALTER\s+TABLE|DELETE\s+FROM|TRUNCATE|UPDATE\s+\w+\s+SET)\b/i, weight: 35, reason: "destructive/mutating SQL" },
    { regex: /\b(?:SELECT\s+.*FROM|INSERT\s+INTO|prisma\.\$executeRaw|queryRaw)\b/i, weight: 20, reason: "raw SQL/query" },
    { regex: /\b(?:mutex|lock|semaphore|atomic|Promise\.all|transaction|\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b)\b/i, weight: 25, reason: "concurrency/transaction" },
    { regex: /\b(?:execSync|spawn|child_process|eval\(|dangerouslySetInnerHTML|innerHTML)\b/i, weight: 30, reason: "shell/eval/XSS surface" },
    { regex: /\b(?:Playwright|Puppeteer|SetContentAsync|NewPageAsync|PdfAsync|RenderHtmlToPdf)\b/i, weight: 30, reason: "headless browser/HTML render" },
    { regex: /\b(?:MethodInfo|MakeGenericMethod|Activator\.CreateInstance|Assembly\.Load|BindingFlags)\b/i, weight: 25, reason: "dynamic reflection dispatch" },
    { regex: /\b(?:jwt|verify|hmac|sha256|bcrypt|argon2|authorize|isAdmin|role|scope|csrf|cors)\b/i, weight: 20, reason: "security/auth symbol" },
    { regex: /^-\s*.*(?:throw\s+|return\s+.*40[13]|assert|validate|Guard\.)/im, weight: 25, reason: "removed guard/validation" },
];
export function globToRegExp(glob) {
    const normalized = glob.replace(/\\/g, "/");
    let out = "^";
    for (let i = 0; i < normalized.length; i += 1) {
        const ch = normalized[i];
        if (ch === "*") {
            if (normalized[i + 1] === "*") {
                if (normalized[i + 2] === "/") {
                    out += "(?:.*/)?";
                    i += 2;
                }
                else {
                    out += ".*";
                    i += 1;
                }
            }
            else {
                out += "[^/]*";
            }
        }
        else if (ch === "?") {
            out += "[^/]";
        }
        else if (/[.+^${}()|[\]\\]/.test(ch)) {
            out += `\\${ch}`;
        }
        else {
            out += ch;
        }
    }
    out += "$";
    return new RegExp(out, "i");
}
function matchesAnyGlob(filePath, globs) {
    const normalized = filePath.replace(/\\/g, "/");
    return globs.some((glob) => globToRegExp(glob).test(normalized));
}
export function isIgnoredPath(filePath, customIgnore = []) {
    if (customIgnore.length > 0 && matchesAnyGlob(filePath, customIgnore)) {
        return true;
    }
    return IGNORED_PATTERNS.some((re) => re.test(filePath));
}
export function scoreFileRisk(filePath, additions, deletions, fileDiff, rules = {}) {
    const ignored = isIgnoredPath(filePath, rules.ignorePaths);
    if (ignored) {
        return {
            path: filePath,
            additions,
            deletions,
            score: 0,
            level: "low",
            reasons: ["ignored non-code/generated file"],
            ignored: true,
        };
    }
    let score = 0;
    const reasons = [];
    if (rules.highRiskPaths && rules.highRiskPaths.length > 0 && matchesAnyGlob(filePath, rules.highRiskPaths)) {
        score += 50;
        reasons.push("matched .vinisa.json highRiskPaths");
    }
    for (const rule of PATH_RULES) {
        if (rule.regex.test(filePath)) {
            score += rule.weight;
            reasons.push(rule.reason);
        }
    }
    // Only inspect added/removed content lines (ignore diff headers).
    const changedLines = fileDiff
        .split("\n")
        .filter((line) => (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---"))
        .join("\n");
    for (const rule of DIFF_RULES) {
        if (rule.regex.test(changedLines)) {
            score += rule.weight;
            reasons.push(rule.reason);
        }
    }
    const churn = additions + deletions;
    if (churn >= 200) {
        score += 25;
        reasons.push("large diff (200+ lines)");
    }
    else if (churn >= 80) {
        score += 15;
        reasons.push("medium diff (80+ lines)");
    }
    else if (churn >= 20) {
        score += 5;
    }
    // Discount test files strongly so production code ranks first in topFiles.
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.go$|Tests\.cs$/i.test(filePath)) {
        score = Math.max(0, Math.round(score * 0.25));
        reasons.push("test file");
    }
    score = Math.min(100, score);
    return {
        path: filePath,
        additions,
        deletions,
        score,
        level: scoreToLevel(score),
        reasons: Array.from(new Set(reasons)),
        ignored: false,
    };
}
export function scoreToLevel(score) {
    if (score >= 45)
        return "high";
    if (score >= 20)
        return "medium";
    return "low";
}
export function computeOverallRisk(files) {
    const active = files.filter((f) => !f.ignored);
    if (active.length === 0)
        return "low";
    const maxScore = Math.max(...active.map((f) => f.score));
    const totalChurn = active.reduce((sum, f) => sum + f.additions + f.deletions, 0);
    if (maxScore >= 45 || totalChurn >= 300)
        return "high";
    if (maxScore >= 20 || totalChurn >= 80)
        return "medium";
    return "low";
}
