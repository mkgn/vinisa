import fs from "node:fs";
const VINISA_TAG_REGEX = /<!--\s*vinisa:v1\s+(\{[\s\S]*?\})\s*-->/m;
export function extractVinisaTag(text) {
    const match = VINISA_TAG_REGEX.exec(text);
    if (!match)
        return null;
    try {
        const parsed = JSON.parse(match[1]);
        if (parsed && typeof parsed === "object" && parsed.version === 1) {
            return parsed;
        }
    }
    catch {
        return null;
    }
    return null;
}
export function readPrBodyFromGitHubEvent(eventPath) {
    const target = eventPath || process.env.GITHUB_EVENT_PATH;
    if (!target || !fs.existsSync(target))
        return "";
    try {
        const raw = JSON.parse(fs.readFileSync(target, "utf8"));
        return typeof raw.pull_request?.body === "string" ? raw.pull_request.body : "";
    }
    catch {
        return "";
    }
}
export function evaluateCiCheck(scan, prBody, mode = "warn") {
    if (scan.skippedLowRisk) {
        return {
            ok: true,
            mode,
            status: "pass",
            message: `PASS: ${scan.skipReason ?? "Low-risk diff; no Vinisa walkthrough required."}`,
            needsReviewCount: 0,
        };
    }
    const tag = extractVinisaTag(prBody);
    if (tag) {
        const needsReviewCount = typeof tag.needsReview === "number" ? tag.needsReview : 0;
        const reviewNote = needsReviewCount > 0 ? ` (${needsReviewCount} item(s) flagged [Needs Review])` : "";
        return {
            ok: true,
            mode,
            status: "pass",
            message: `PASS: Vinisa walkthrough found in PR (risk=${tag.risk ?? scan.riskLevel}, questions=${tag.questions ?? "?"})${reviewNote}.`,
            needsReviewCount,
            tag,
        };
    }
    const hint = `No Vinisa walkthrough found in PR description for ${scan.project} (risk=${scan.riskLevel}, ${scan.topFiles.length} top file(s)). Run "npx vinisa-cli scan ." and attach via "npx vinisa-cli pr .".`;
    if (mode === "warn") {
        return {
            ok: true,
            mode,
            status: "warn",
            message: `WARN: ${hint}`,
            needsReviewCount: 0,
        };
    }
    return {
        ok: false,
        mode,
        status: "fail",
        message: `FAIL: ${hint}`,
        needsReviewCount: 0,
    };
}
