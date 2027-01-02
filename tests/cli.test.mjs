import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import {
  buildSkillGapReport,
  classifyItemHeuristic,
  formatSkillGapMarkdown,
  refineItemsWithLlm,
} from "../dist/analyze.js";
import { redactSecrets } from "../dist/redact.js";
import { scoreFileRisk, globToRegExp } from "../dist/risk.js";
import {
  appendSession,
  findSessionByDiffHash,
  formatWalkthroughMarkdown,
  loadProjectLog,
  mergeWalkthroughIntoBody,
  updateSessionTargetResult,
} from "../dist/storage.js";
import { installHook, uninstallHook } from "../dist/hook.js";
import { assertSafeGitRef, getProjectName, scanRepository, scanRepositoryPerCommit } from "../dist/git.js";
import {
  flattenSessionRows,
  parseGitHubRepoFromRemote,
  registerSyncAdapter,
  syncSession,
  syncSessionTargets,
  testSyncAdapter,
  testSyncTargets,
} from "../dist/sync.js";
import { extractAddedUnitsFromDiff } from "../dist/units.js";
import { loadLocalEnv } from "../dist/env.js";
import {
  computeQuestionBudget,
  DEFAULT_CONFIG,
  isAllowedRemoteUrl,
  loadRepoConfigWithExtends,
  resolveEffectiveSkillLevel,
  resolveEffectiveSyncTargets,
} from "../dist/config.js";
import { initRepository, upgradeRepository } from "../dist/init.js";
import { evaluateAnswerQuality } from "../dist/quality.js";
import { evaluateCiCheck, extractVinisaTag } from "../dist/ci.js";
import {
  buildDigestSummary,
  fetchGitHubDigestRecords,
  formatDigestMarkdown,
  formatDigestSlackPayload,
  loadLocalDigestRecords,
  parseSinceToDate,
} from "../dist/digest.js";
import {
  formatSearchHits,
  loadJsonlSearchables,
  loadLocalSearchables,
  searchQaItems,
  tokenizeQuery,
} from "../dist/search.js";
import { detectLlmProvider, synthesizeSearchAnswer } from "../dist/llm.js";
import {
  buildDeliveryReport,
  formatDeliveryReportHtml,
  formatDeliveryReportMarkdown,
  loadLocalReportSessions,
} from "../dist/report.js";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initTempGitRepo(prefix) {
  const dir = makeTempDir(prefix);
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "Test Dev"]);
  return dir;
}

test("redactSecrets masks API keys, bearer tokens, connection strings, and emails", () => {
  const sample = [
    "const k = 'sk-1234567890abcdefghijklmnop';",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
    "postgres://admin:supersecret@db.internal:5432/app",
    "owner: dev@example.com",
  ].join("\n");

  const result = redactSecrets(sample);
  assert.ok(result.count >= 4, `expected >= 4 redactions, got ${result.count}`);
  assert.ok(!result.text.includes("sk-1234567890"));
  assert.ok(!result.text.includes("supersecret"));
  assert.ok(!result.text.includes("dev@example.com"));
  assert.ok(result.text.includes("[REDACTED:OPENAI_KEY]"));
  assert.ok(result.text.includes("[REDACTED:BEARER_TOKEN]"));
});

test("scoreFileRisk ranks production reflection/playwright higher than large test file", () => {
  const renderer = scoreFileRisk(
    "Core/HtmlPdfRenderer.cs",
    53,
    0,
    "+ await page.SetContentAsync(html);\n+ return await page.PdfAsync();"
  );
  const reflection = scoreFileRisk(
    "Core/ReportExecutionService.cs",
    38,
    8,
    "+ var method = ParameterizedMethod.MakeGenericMethod(args);"
  );
  const testFile = scoreFileRisk(
    "Tests/ReportExportServiceTests.cs",
    166,
    0,
    "+ Assert.True(File.Exists(file.FilePath));\n+ var scope = jwt;"
  );
  const mjsTestFile = scoreFileRisk(
    "tests/cli.test.mjs",
    200,
    0,
    "+ const x = execSync('git');\n+ const y = 'DROP TABLE foo';"
  );

  assert.ok(renderer.score > testFile.score, "renderer should outrank test file");
  assert.ok(reflection.score > testFile.score, "reflection should outrank test file");
  assert.ok(mjsTestFile.reasons.includes("test file"), ".mjs test file should be discounted");
  assert.ok(mjsTestFile.score < 50, ".mjs test file score should be discounted");
});

test("scoreFileRisk honors custom highRiskPaths and ignorePaths globs", () => {
  assert.ok(globToRegExp("**/custom-core/**").test("src/custom-core/engine.ts"));
  const boosted = scoreFileRisk("src/custom-core/engine.ts", 5, 0, "+ const x = 1;", {
    highRiskPaths: ["**/custom-core/**"],
  });
  assert.equal(boosted.level, "high");
  assert.ok(boosted.score >= 50);

  const ignored = scoreFileRisk("src/generated/types.ts", 300, 0, "+ export type A = string;", {
    ignorePaths: ["**/generated/**"],
  });
  assert.equal(ignored.ignored, true);
  assert.equal(ignored.score, 0);
});

test("storage caches by diffHash and merges PR walkthrough cleanly in place", () => {
  const outDir = makeTempDir("receipt-store-");
  try {
    const session = {
      id: "2026-12-23T12:00:00.000Z",
      mode: "agent-skill",
      branch: "feat/auth",
      commitSha: "abc1234",
      diffSource: "last-commit",
      diffRange: "HEAD~1..HEAD",
      diffHash: "deadbeef1234",
      riskLevel: "high",
      files: ["src/auth.ts"],
      qa: [{ question: "Why?", answer: "Closes race condition." }],
    };

    appendSession("demo-proj", "/tmp/demo-proj", session, outDir);
    const found = findSessionByDiffHash("demo-proj", "/tmp/demo-proj", "deadbeef1234", outDir);
    assert.ok(found);
    assert.equal(found.commitSha, "abc1234");
    assert.equal(findSessionByDiffHash("demo-proj", "/tmp/demo-proj", "otherhash", outDir), null);

    const md1 = formatWalkthroughMarkdown(session);
    const merged1 = mergeWalkthroughIntoBody("Existing PR summary.", md1);
    assert.ok(merged1.startsWith("Existing PR summary."));
    assert.equal((merged1.match(/### Author Walkthrough/g) ?? []).length, 1);

    const md2 = formatWalkthroughMarkdown({ ...session, commitSha: "def5678" });
    const merged2 = mergeWalkthroughIntoBody(merged1, md2);
    assert.equal((merged2.match(/### Author Walkthrough/g) ?? []).length, 1);
    assert.ok(merged2.includes("def5678"));
    assert.ok(!merged2.includes("abc1234"));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("installHook and uninstallHook preserve existing hook content", () => {
  const repo = initTempGitRepo("receipt-hook-");
  try {
    const hookPath = path.join(repo, ".git", "hooks", "pre-commit");
    fs.writeFileSync(hookPath, "#!/bin/sh\necho existing\n", "utf8");

    const installed = installHook(repo, "pre-commit");
    assert.equal(installed.action, "installed");
    const afterInstall = fs.readFileSync(hookPath, "utf8");
    assert.ok(afterInstall.includes("echo existing"));
    assert.ok(afterInstall.includes("command -v vinisa"));
    assert.ok(afterInstall.includes("VINISA_SKIP_HOOK"));
    assert.ok(afterInstall.includes("npx.cmd --version >/dev/null 2>&1"));
    assert.ok(afterInstall.includes("npx.cmd --yes vinisa-cli check . --staged --mode warn"));
    assert.ok(afterInstall.includes("npx --yes vinisa-cli check . --staged --mode warn"));
    assert.ok(!afterInstall.includes("dist/cli.js"), "should not hardcode local cli.js path by default");

    const required = installHook(repo, "pre-commit", undefined, "require");
    assert.equal(required.action, "updated");
    const afterRequire = fs.readFileSync(hookPath, "utf8");
    assert.ok(afterRequire.includes("--mode require"));

    const updated = installHook(repo, "pre-commit");
    assert.equal(updated.action, "updated");

    const removed = uninstallHook(repo, "pre-commit");
    assert.equal(removed.action, "uninstalled");
    const afterRemove = fs.readFileSync(hookPath, "utf8");
    assert.ok(afterRemove.includes("echo existing"));
    assert.ok(!afterRemove.includes("vinisa"));

    // post-commit hook runs non-blocking sync . with VINISA_SKIP_SYNC bypass
    const postRes = installHook(repo, "post-commit");
    assert.equal(postRes.action, "installed");
    const postContent = fs.readFileSync(path.join(repo, ".git", "hooks", "post-commit"), "utf8");
    assert.ok(postContent.includes("VINISA_SKIP_SYNC"));
    assert.ok(postContent.includes("sync ."));
    assert.ok(postContent.includes("exit 0"));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("scanRepository reads .vinisa.json policy from target repo", () => {
  const repo = initTempGitRepo("receipt-cfg-");
  try {
    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({ maxQuestions: 3, skipAllowed: false, minChurnToTrigger: 0, highRiskPaths: ["src/core/**"] }),
      "utf8"
    );
    fs.mkdirSync(path.join(repo, "src", "core"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "core", "app.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);

    fs.writeFileSync(path.join(repo, "src", "core", "app.ts"), "export const v = 2;\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "bump v"]);

    const res = scanRepository({ repoPath: repo, last: true });
    assert.equal(res.policy.configSource, ".vinisa.json");
    assert.equal(res.policy.maxQuestions, 3);
    assert.equal(res.policy.skipAllowed, false);
    assert.equal(res.riskLevel, "high");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("syncSession writes jsonl sink, posts http sink with bearer auth, and tracks offline status", async () => {
  const dir = makeTempDir("receipt-sync-");
  const session = {
    id: "2026-12-23T14:00:00.000Z",
    mode: "agent-skill",
    branch: "feat/sync",
    commitSha: "1122334",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "cafebabe0001",
    riskLevel: "medium",
    files: ["src/sync.ts"],
    qa: [{ question: "Offline safe?", answer: "Writes locally first." }],
  };

  try {
    // 1. JSONL sink
    const jsonlPath = path.join(dir, "audit.jsonl");
    const jsonlRes = await syncSession("sync-demo", dir, session, { type: "jsonl", jsonlPath });
    assert.equal(jsonlRes.ok, true);
    const lines = fs.readFileSync(jsonlPath, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]).diffHash, "cafebabe0001");

    // 2. HTTP sink with bearer token
    let receivedAuth = "";
    let receivedHash = "";
    const server = http.createServer((req, res) => {
      receivedAuth = req.headers.authorization ?? "";
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        receivedHash = JSON.parse(body).session.diffHash;
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ stored: true }));
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const url = `http://127.0.0.1:${addr.port}/api/v1/sessions`;
    process.env.TEST_RECEIPT_TOKEN = "secret-tok";

    try {
      const httpRes = await syncSession("sync-demo", dir, session, {
        type: "http",
        endpoint: url,
        tokenEnv: "TEST_RECEIPT_TOKEN",
        timeoutMs: 2000,
      });
      assert.equal(httpRes.ok, true);
      assert.equal(receivedAuth, "Bearer secret-tok");
      assert.equal(receivedHash, "cafebabe0001");
    } finally {
      delete process.env.TEST_RECEIPT_TOKEN;
      await new Promise((resolve) => server.close(resolve));
    }

    // 3. Offline per-target status update in local log
    appendSession("sync-demo", dir, session, dir);
    updateSessionTargetResult("sync-demo", dir, session.id, "sheets", { synced: false, error: "ECONNREFUSED" }, dir);
    let log = loadProjectLog("sync-demo", dir, dir);
    assert.equal(log.sessions[0].synced, false);
    assert.equal(log.sessions[0].syncResults.sheets.synced, false);
    assert.equal(log.sessions[0].syncResults.sheets.error, "ECONNREFUSED");

    updateSessionTargetResult("sync-demo", dir, session.id, "sheets", { synced: true }, dir);
    log = loadProjectLog("sync-demo", dir, dir);
    assert.equal(log.sessions[0].synced, true);
    assert.equal(log.sessions[0].syncResults.sheets.synced, true);
    assert.equal(log.sessions[0].syncError, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("syncSession github-issue posts formatted issue, respects minRiskToSync, and parses remotes", async () => {
  assert.equal(parseGitHubRepoFromRemote("https://github.com/mkgn/vinisa.git"), "mkgn/vinisa");
  assert.equal(parseGitHubRepoFromRemote("git@github.com:mkgn/vinisa.git"), "mkgn/vinisa");

  const dir = makeTempDir("receipt-gh-");
  const session = {
    id: "2026-12-23T15:30:00.000Z",
    mode: "agent-skill",
    branch: "main",
    commitSha: "d56648b",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "abcd1234ef56",
    riskLevel: "medium",
    files: ["src/sync.ts"],
    qa: [{ question: "Why?", answer: "Zero-server GitHub Issue board." }],
  };

  let receivedPath = "";
  let receivedPayload = null;
  let receivedAuth = "";
  const server = http.createServer((req, res) => {
    receivedPath = req.url ?? "";
    receivedAuth = req.headers.authorization ?? "";
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
      return;
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      receivedPayload = JSON.parse(body);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ number: 7, html_url: "https://github.com/mkgn/vinisa/issues/7" }));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const mockApi = `http://127.0.0.1:${addr.port}`;
  process.env.TEST_GH_TOKEN = "ghp_mocktoken123";

  try {
    // Filtered out by minRiskToSync: "high"
    const skippedRes = await syncSession("vinisa", dir, session, {
      type: "github-issue",
      repo: "mkgn/vinisa",
      endpoint: mockApi,
      tokenEnv: "TEST_GH_TOKEN",
      minRiskToSync: "high",
    });
    assert.equal(skippedRes.skipped, true);
    assert.equal(skippedRes.attempted, false);

    // Synced when risk meets threshold
    const okRes = await syncSession("vinisa", dir, session, {
      type: "github-issue",
      repo: "mkgn/vinisa",
      endpoint: mockApi,
      tokenEnv: "TEST_GH_TOKEN",
      labels: ["vinisa"],
      minRiskToSync: "low",
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.target, "https://github.com/mkgn/vinisa/issues/7");
    assert.equal(receivedPath, "/repos/mkgn/vinisa/issues");
    assert.equal(receivedAuth, "Bearer ghp_mocktoken123");
    assert.ok(receivedPayload.labels.includes("vinisa"));
    assert.ok(receivedPayload.labels.includes("risk:medium"));
    assert.ok(receivedPayload.body.includes("### Author Walkthrough"));
  } finally {
    delete process.env.TEST_GH_TOKEN;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extractAddedUnitsFromDiff detects new units across TS, C#, Python, Go, and Rust", () => {
  const tsDiff = [
    "+++ b/src/service.ts",
    "+export class TokenService {",
    "+export async function refreshToken(id: string) {",
    "+export const revokeAll = (userId: string) => {",
    "+// export function ignoredComment() {}",
  ].join("\n");
  const tsUnits = extractAddedUnitsFromDiff("src/service.ts", tsDiff);
  assert.deepEqual(
    tsUnits.map((u) => `${u.kind}:${u.name}`),
    ["class:TokenService", "function:refreshToken", "function:revokeAll"]
  );

  const csDiff = [
    "+++ b/Core/Renderer.cs",
    "+public sealed class PlaywrightRenderer {",
    "+public async Task<byte[]> RenderPdfAsync(string html) {",
  ].join("\n");
  const csUnits = extractAddedUnitsFromDiff("Core/Renderer.cs", csDiff);
  assert.deepEqual(
    csUnits.map((u) => `${u.kind}:${u.name}`),
    ["class:PlaywrightRenderer", "method:RenderPdfAsync"]
  );

  const polyDiff = [
    "+def compute_tax(amount):",
    "+func (s *Store) Save(id string) error {",
    "+pub async fn verify_sig(data: &[u8]) -> bool {",
  ].join("\n");
  const polyUnits = extractAddedUnitsFromDiff("mixed.txt", polyDiff);
  assert.deepEqual(
    polyUnits.map((u) => `${u.kind}:${u.name}`),
    ["function:compute_tax", "method:Save", "function:verify_sig"]
  );
});

test("loadLocalEnv loads missing vars from .env without overwriting existing env", () => {
  const dir = makeTempDir("vinisa-env-");
  try {
    fs.writeFileSync(
      path.join(dir, ".env"),
      [
        "# comment",
        "VINISA_TEST_A=hello",
        'VINISA_TEST_B="quoted-value"',
        "VINISA_TEST_EXISTING=from-file",
      ].join("\n"),
      "utf8"
    );
    delete process.env.VINISA_TEST_A;
    delete process.env.VINISA_TEST_B;
    process.env.VINISA_TEST_EXISTING = "already-set";

    const loaded = loadLocalEnv(dir);
    assert.equal(loaded, true);
    assert.equal(process.env.VINISA_TEST_A, "hello");
    assert.equal(process.env.VINISA_TEST_B, "quoted-value");
    assert.equal(process.env.VINISA_TEST_EXISTING, "already-set");
  } finally {
    delete process.env.VINISA_TEST_A;
    delete process.env.VINISA_TEST_B;
    delete process.env.VINISA_TEST_EXISTING;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("formatWalkthroughMarkdown includes optional file/symbol target", () => {
  const md = formatWalkthroughMarkdown({
    id: "2026-12-23T17:00:00.000Z",
    mode: "agent-skill",
    branch: "main",
    commitSha: "5dde9b8",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "112233445566",
    riskLevel: "medium",
    files: ["src/sync.ts"],
    qa: [
      {
        file: "src/sync.ts",
        symbol: "parseGitHubRepoFromRemote",
        question: "What if the remote URL uses SSH?",
        answer: "Handled by the [/:] regex.",
      },
    ],
  });
  assert.ok(md.includes("`src/sync.ts::parseGitHubRepoFromRemote`"));
});

test("computeQuestionBudget scales adaptively with added units and high-risk files", () => {
  const fixedBudget = computeQuestionBudget(DEFAULT_CONFIG, 12, 4);
  assert.equal(fixedBudget.recommendedQuestions, 2);

  const adaptiveConfig = {
    ...DEFAULT_CONFIG,
    questionMode: "adaptive",
    maxQuestions: 8,
    adaptiveQuestions: { base: 2, perNewUnits: 3, perHighRiskFile: 1, min: 1 },
  };
  const mid = computeQuestionBudget(adaptiveConfig, 10, 2);
  assert.equal(mid.recommendedQuestions, 6);
  assert.ok(mid.questionBreakdown.includes("+3 (10 added units)"));
  assert.ok(mid.questionBreakdown.includes("+1 (2 high-risk files)"));

  const capped = computeQuestionBudget(adaptiveConfig, 30, 5);
  assert.equal(capped.recommendedQuestions, 8);
  assert.ok(capped.questionBreakdown.includes("capped at max 8"));
});

test("formatWalkthroughMarkdown flags needsReview items clearly", () => {
  const md = formatWalkthroughMarkdown({
    id: "2026-12-23T17:30:00.000Z",
    mode: "agent-skill",
    branch: "main",
    commitSha: "5dde9b8",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "aabbccddeeff",
    riskLevel: "high",
    files: ["src/config.ts"],
    qa: [
      {
        question: "Why does clampInt cap at 30?",
        answer: "Not sure, AI generated this line.",
        needsReview: true,
      },
    ],
  });
  assert.ok(md.includes("**[Needs Review]**"));
  assert.ok(md.includes('"needsReview":1'));
});

test("initRepository scaffolds multi-IDE files with presets and preserves existing AGENTS.md", async () => {
  const dir = makeTempDir("vinisa-init-");
  try {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Team Rules\nAlways write tests.\n", "utf8");

    const res = await initRepository({ repoPath: dir, preset: "strict", allIdes: true });
    assert.equal(res.preset, "strict");

    const cfg = JSON.parse(fs.readFileSync(path.join(dir, ".vinisa.json"), "utf8"));
    assert.equal(cfg.questionMode, "adaptive");
    assert.equal(cfg.skipAllowed, false);
    assert.equal(cfg.maxQuestions, 10);

    assert.ok(fs.existsSync(path.join(dir, ".agents", "skills", "vinisa", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(dir, ".cursor", "rules", "vinisa.mdc")));
    const copilotPath = path.join(dir, ".github", "copilot-instructions.md");
    assert.ok(fs.existsSync(copilotPath));
    assert.ok(fs.readFileSync(copilotPath, "utf8").includes("locally only"));

    const agentsMd = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.ok(agentsMd.includes("Always write tests."));
    assert.ok(agentsMd.includes("<!-- >>> vinisa >>> -->"));
    assert.ok(agentsMd.includes("npx --yes vinisa-cli scan ."));

    // Custom --runner override (e.g. for published npm)
    await initRepository({ repoPath: dir, runner: "npx vinisa", skillsOnly: true });
    const customSkill = fs.readFileSync(path.join(dir, ".agents", "skills", "vinisa", "SKILL.md"), "utf8");
    assert.ok(customSkill.includes("npx vinisa scan ."));

    // Re-running init without --force keeps existing .vinisa.json and does not duplicate AGENTS.md block.
    const res2 = await initRepository({ repoPath: dir, preset: "lite", allIdes: true });
    const cfgOutcome = res2.files.find((f) => f.file === ".vinisa.json");
    assert.equal(cfgOutcome?.status, "kept");
    const agentsMd2 = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.equal((agentsMd2.match(/<!-- >>> vinisa >>> -->/g) ?? []).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("initRepository --from fetches remote config & SKILL.md, and extends caches remote policy with offline fallback", async () => {
  assert.equal(isAllowedRemoteUrl("https://example.com/policy.json"), true);
  assert.equal(isAllowedRemoteUrl("http://127.0.0.1:8080/policy.json"), true);
  assert.equal(isAllowedRemoteUrl("http://evil.example.com/policy.json"), false);

  const repo = initTempGitRepo("vinisa-remote-");
  let policyHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/team/.vinisa.json" || req.url === "/api/v1/policy") {
      policyHits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          questionMode: "adaptive",
          maxQuestions: 9,
          skipAllowed: false,
          highRiskPaths: ["**/payments/**"],
        })
      );
      return;
    }
    if (req.url === "/team/SKILL.md") {
      res.writeHead(200, { "content-type": "text/markdown" });
      res.end("---\nname: vinisa\n---\n# Custom Team Skill\n");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Remote bootstrap via --from
    const initRes = await initRepository({ repoPath: repo, fromUrl: `${baseUrl}/team` });
    assert.equal(initRes.remoteSkillFetched, true);
    const skillText = fs.readFileSync(path.join(repo, ".agents", "skills", "vinisa", "SKILL.md"), "utf8");
    assert.ok(skillText.includes("# Custom Team Skill"));
    const bootstrappedCfg = JSON.parse(fs.readFileSync(path.join(repo, ".vinisa.json"), "utf8"));
    assert.equal(bootstrappedCfg.maxQuestions, 9);

    // 2. Live extends with local override + TTL cache
    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({ extends: `${baseUrl}/api/v1/policy`, maxQuestions: 5, policyCacheTtlSec: 3600 }),
      "utf8"
    );
    policyHits = 0;
    const loaded1 = await loadRepoConfigWithExtends(repo);
    assert.equal(loaded1.source, "remote+local");
    assert.equal(loaded1.config.skipAllowed, false); // inherited from remote
    assert.equal(loaded1.config.maxQuestions, 5); // overridden locally
    assert.deepEqual(loaded1.config.highRiskPaths, ["**/payments/**"]);
    assert.equal(policyHits, 1);

    // Second call hits cache (no extra HTTP request)
    const loaded2 = await loadRepoConfigWithExtends(repo);
    assert.equal(loaded2.source, "remote+local");
    assert.equal(policyHits, 1);

    // Stop server -> offline fallback still works via cache
    await new Promise((resolve) => server.close(resolve));
    const loadedOffline = await loadRepoConfigWithExtends(repo);
    assert.equal(loadedOffline.source, "remote+local");
    assert.equal(loadedOffline.config.skipAllowed, false);
  } finally {
    try {
      server.close();
    } catch {
      // already closed
    }
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("FR-9 security hardening: rejects unsafe git refs, redacts custom terms, and enforces allowedSyncRepos", async () => {
  assert.throws(() => assertSafeGitRef("--exec=evil", "baseBranch"), /must not start with "-"/);
  assert.throws(() => assertSafeGitRef("-p", "commit"), /must not start with "-"/);
  assert.throws(() => assertSafeGitRef("main..HEAD", "baseBranch"), /disallowed/);
  assert.equal(assertSafeGitRef("feature/auth-fix", "baseBranch"), "feature/auth-fix");

  const redacted = redactSecrets("Connects to AcmeCorp internal billing at acme.internal", [
    "AcmeCorp",
    "acme.internal",
  ]);
  assert.equal(redacted.count, 2);
  assert.ok(!redacted.text.includes("AcmeCorp"));
  assert.ok(!redacted.text.includes("acme.internal"));

  const blocked = await syncSession(
    "client-app",
    process.cwd(),
    {
      id: "2026-12-26T08:00:00.000Z",
      mode: "agent-skill",
      branch: "main",
      commitSha: "abc1234",
      diffSource: "last-commit",
      diffRange: "HEAD~1..HEAD",
      diffHash: "998877665544",
      riskLevel: "high",
      files: ["src/a.ts"],
      qa: [{ question: "Why?", answer: "Test." }],
    },
    { type: "github-issue", repo: "wrong-org/public-repo" },
    { allowedSyncRepos: ["my-org/private-logs"] }
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /allowedSyncRepos/);
});

test("FR-4 github-issue upserts existing issue by diffHash instead of creating duplicates", async () => {
  const dir = makeTempDir("vinisa-upsert-");
  const session = {
    id: "2026-12-26T08:10:00.000Z",
    mode: "agent-skill",
    branch: "feat/upsert",
    commitSha: "f00ba12",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "deadbeef9999",
    riskLevel: "high",
    files: ["src/sync.ts"],
    qa: [{ question: "Does it dedupe?", answer: "Yes, PATCHes existing issue." }],
  };

  let postCount = 0;
  let patchCount = 0;
  let storedIssue = null;

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url?.startsWith("/repos/mkgn/vinisa/issues")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(storedIssue ? [storedIssue] : []));
      return;
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const payload = JSON.parse(body);
      if (req.method === "POST") {
        postCount += 1;
        storedIssue = { number: 42, html_url: "https://github.com/mkgn/vinisa/issues/42", body: payload.body };
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(storedIssue));
        return;
      }
      if (req.method === "PATCH" && req.url === "/repos/mkgn/vinisa/issues/42") {
        patchCount += 1;
        storedIssue = { number: 42, html_url: "https://github.com/mkgn/vinisa/issues/42", body: payload.body };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(storedIssue));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const mockApi = `http://127.0.0.1:${addr.port}`;
  process.env.TEST_GH_UPSERT_TOKEN = "ghp_mock";

  try {
    const first = await syncSession("vinisa", dir, session, {
      type: "github-issue",
      repo: "mkgn/vinisa",
      endpoint: mockApi,
      tokenEnv: "TEST_GH_UPSERT_TOKEN",
    });
    assert.equal(first.ok, true);
    assert.equal(first.action, "created");
    assert.equal(first.issueNumber, 42);
    assert.equal(postCount, 1);
    assert.equal(patchCount, 0);

    // Second sync with same diffHash (even without cached issueNumber) finds Issue #42 and PATCHes it
    const second = await syncSession("vinisa", dir, { ...session, qa: [{ question: "Updated?", answer: "Yes." }] }, {
      type: "github-issue",
      repo: "mkgn/vinisa",
      endpoint: mockApi,
      tokenEnv: "TEST_GH_UPSERT_TOKEN",
    });
    assert.equal(second.ok, true);
    assert.equal(second.action, "updated");
    assert.equal(second.issueNumber, 42);
    assert.equal(postCount, 1);
    assert.equal(patchCount, 1);
  } finally {
    delete process.env.TEST_GH_UPSERT_TOKEN;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FR-7 evaluateAnswerQuality rejects generic/short answers, allows needsReview, and soft-warns AI boilerplate", () => {
  const shortRes = evaluateAnswerQuality({ answer: "lgtm" });
  assert.ok(shortRes.error, "should reject generic answer");

  const unsureRes = evaluateAnswerQuality({ answer: "unsure", needsReview: true });
  assert.equal(unsureRes.error, undefined);

  const goodRes = evaluateAnswerQuality({
    answer: "Redis check runs before signing so revoked tokens cannot refresh.",
  });
  assert.equal(goodRes.error, undefined);
  assert.equal(goodRes.warning, undefined);
  assert.equal(goodRes.wordCount, 10);

  const aiRes = evaluateAnswerQuality({
    answer: "In summary, this comprehensive solution seamlessly leverages a robust architecture to handle all edge cases.",
  });
  assert.equal(aiRes.error, undefined);
  assert.ok(aiRes.warning, "should soft-warn on AI boilerplate");
});

test("FR-8 extractAddedUnitsFromDiff tracks exact line numbers and renders file:lines::symbol", () => {
  const diff = [
    "+++ b/src/auth.ts",
    "@@ -10,2 +10,5 @@",
    " const unchanged = 1;",
    "+export function verifySession(id: string) {",
    "+  return Boolean(id);",
    "+}",
  ].join("\n");
  const units = extractAddedUnitsFromDiff("src/auth.ts", diff);
  assert.equal(units.length, 1);
  assert.equal(units[0].name, "verifySession");
  assert.equal(units[0].line, 11);

  const md = formatWalkthroughMarkdown({
    id: "2026-12-26T09:00:00.000Z",
    mode: "agent-skill",
    branch: "main",
    commitSha: "c470598",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "1234567890ab",
    riskLevel: "high",
    files: ["src/auth.ts"],
    qa: [
      {
        file: "src/auth.ts",
        lines: "11-13",
        symbol: "verifySession",
        question: "What if id is whitespace?",
        answer: "Trimmed before calling verifySession in middleware.",
      },
    ],
  });
  assert.ok(md.includes("`src/auth.ts:11-13::verifySession`"));
});

test("FR-3 evaluateCiCheck supports pass, non-blocking warn, and blocking require modes", () => {
  const fakeScan = {
    project: "vinisa",
    repoPath: "/tmp/vinisa",
    branch: "feat/x",
    commitSha: "abc1234",
    diffSource: "branch",
    diffRange: "origin/main...HEAD",
    diffHash: "aaaabbbbcccc",
    riskLevel: "high",
    totalAdditions: 50,
    totalDeletions: 5,
    totalChangedFiles: 1,
    changedFiles: [],
    topFiles: [{ path: "src/auth.ts", additions: 50, deletions: 5, score: 80, level: "high", reasons: [], ignored: false }],
    addedUnits: [],
    totalAddedUnits: 0,
    commitMessages: [],
    diffPreview: "",
    redactionCount: 0,
    skippedLowRisk: false,
    policy: {
      configSource: "default",
      questionMode: "fixed",
      recommendedQuestions: 2,
      maxQuestions: 2,
      questionBreakdown: "fixed max 2",
      skipAllowed: true,
      minChurnToTrigger: 15,
      syncType: "local",
    },
  };

  const warnMissing = evaluateCiCheck(fakeScan, "Regular PR body without walkthrough", "warn");
  assert.equal(warnMissing.ok, true);
  assert.equal(warnMissing.status, "warn");

  const failMissing = evaluateCiCheck(fakeScan, "Regular PR body without walkthrough", "require");
  assert.equal(failMissing.ok, false);
  assert.equal(failMissing.status, "fail");

  const prBodyWithTag = 'Summary\n\n<!-- vinisa:v1 {"version":1,"risk":"high","questions":2,"needsReview":1} -->';
  assert.ok(extractVinisaTag(prBodyWithTag));
  const passFound = evaluateCiCheck(fakeScan, prBodyWithTag, "require");
  assert.equal(passFound.ok, true);
  assert.equal(passFound.status, "pass");
  assert.equal(passFound.needsReviewCount, 1);
});

test("FR-5 digest aggregates local and GitHub repos, filters by --since, and groups needs-review without dev leaderboards", async () => {
  const dir = makeTempDir("vinisa-digest-");
  const now = new Date("2026-12-26T12:00:00.000Z");
  const since = parseSinceToDate("7d", now);

  try {
    // Project A: 1 recent high-risk with needsReview, 1 old session outside 7d window
    appendSession(
      "alpha-api",
      "/tmp/alpha-api",
      {
        id: "2026-12-25T10:00:00.000Z",
        mode: "agent-skill",
        branch: "feat/billing",
        commitSha: "aaa1111",
        diffSource: "last-commit",
        diffRange: "HEAD~1..HEAD",
        diffHash: "h1",
        riskLevel: "high",
        files: ["src/billing/charge.ts"],
        qa: [
          {
            file: "src/billing/charge.ts",
            lines: "40-52",
            symbol: "chargeCard",
            question: "What if Stripe times out?",
            answer: "Unsure if retry is idempotent.",
            needsReview: true,
          },
        ],
      },
      dir
    );
    appendSession(
      "alpha-api",
      "/tmp/alpha-api",
      {
        id: "2026-11-01T10:00:00.000Z",
        mode: "agent-skill",
        branch: "main",
        commitSha: "old0000",
        diffSource: "last-commit",
        diffRange: "HEAD~1..HEAD",
        diffHash: "h0",
        riskLevel: "high",
        files: ["src/old.ts"],
        qa: [{ question: "Old?", answer: "Outside window." }],
      },
      dir
    );

    const localRecs = loadLocalDigestRecords(dir);
    const summary = buildDigestSummary(localRecs, since, now);
    assert.equal(summary.totalProjects, 1);
    assert.equal(summary.totalSessions, 1);
    assert.equal(summary.highRiskSessions, 1);
    assert.equal(summary.totalNeedsReview, 1);

    const md = formatDigestMarkdown(summary);
    assert.ok(md.includes("## alpha-api"));
    assert.ok(md.includes("### Needs Review Triage"));
    assert.ok(md.includes("src/billing/charge.ts:40-52::chargeCard"));
    assert.ok(!md.includes("old0000"));

    const slack = formatDigestSlackPayload(summary);
    assert.ok(slack.text.includes("1 needs-review"));
    assert.ok(Array.isArray(slack.blocks) && slack.blocks.length >= 3);

    // GitHub API cross-repo digest fetch
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify([
          {
            title: "[vinisa] beta main@bbb2222 (high)",
            html_url: "https://github.com/org/beta/issues/9",
            created_at: "2026-12-25T11:00:00.000Z",
            body: [
              "### Author Walkthrough",
              "- **Q:** Why skip lock? **[Needs Review]**",
              "  **A:** Not sure if safe under load.",
              '<!-- vinisa:v1 {"version":1,"risk":"high","commitSha":"bbb2222","files":["src/lock.ts"],"questions":1,"skipped":0,"needsReview":1,"ts":"2026-12-25T11:00:00.000Z"} -->',
            ].join("\n"),
          },
        ])
      );
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    try {
      const ghRecs = await fetchGitHubDigestRecords(["org/beta"], {
        since,
        baseApi: `http://127.0.0.1:${addr.port}`,
      });
      assert.equal(ghRecs.length, 1);
      assert.equal(ghRecs[0].project, "org/beta");
      assert.equal(ghRecs[0].needsReviewItems.length, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FR-2 lockedKeys prevents repo .vinisa.json from overriding org-enforced settings", async () => {
  const repo = initTempGitRepo("vinisa-locked-");
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        questionMode: "adaptive",
        maxQuestions: 8,
        skipAllowed: false,
        highRiskPaths: ["**/auth/**", "**/billing/**"],
        lockedKeys: ["skipAllowed", "highRiskPaths"],
      })
    );
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const policyUrl = `http://127.0.0.1:${addr.port}/api/v1/policy`;

  try {
    // Repo tries to weaken skipAllowed=true and clear highRiskPaths, while customizing maxQuestions=4
    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({
        extends: policyUrl,
        skipAllowed: true,
        highRiskPaths: [],
        maxQuestions: 4,
      }),
      "utf8"
    );

    const loaded = await loadRepoConfigWithExtends(repo);
    assert.equal(loaded.source, "remote+local");
    assert.deepEqual(loaded.lockedKeys, ["skipAllowed", "highRiskPaths"]);
    assert.equal(loaded.config.skipAllowed, false, "locked skipAllowed must remain false");
    assert.deepEqual(loaded.config.highRiskPaths, ["**/auth/**", "**/billing/**"], "locked highRiskPaths must remain org value");
    assert.equal(loaded.config.maxQuestions, 4, "unlocked maxQuestions may still be overridden locally");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("FR-10 searchQaItems ranks symbol/file/answer hits, strips stopwords, and loads local + JSONL logs", () => {
  const tokens = tokenizeQuery("why did we add redis lock?");
  assert.deepEqual(tokens, ["add", "redis", "lock"]);

  const dir = makeTempDir("vinisa-search-");
  try {
    appendSession(
      "payments-api",
      "/tmp/payments-api",
      {
        id: "2026-12-26T10:00:00.000Z",
        mode: "agent-skill",
        branch: "feat/retry",
        commitSha: "111aaaa",
        diffSource: "last-commit",
        diffRange: "HEAD~1..HEAD",
        diffHash: "h1",
        riskLevel: "high",
        files: ["src/billing/retry.ts"],
        qa: [
          {
            file: "src/billing/retry.ts",
            lines: "12-28",
            symbol: "acquireBillingLock",
            question: "Why use Redis NX lock before charging?",
            answer: "Prevents duplicate Stripe charges on concurrent webhook retries.",
          },
          {
            file: "src/health.ts",
            symbol: "ping",
            question: "Why return 200?",
            answer: "Standard load balancer healthcheck.",
          },
        ],
      },
      dir
    );

    const items = loadLocalSearchables(dir);
    assert.equal(items.length, 2);

    const hits = searchQaItems(items, "why did we add redis lock in acquireBillingLock?");
    assert.equal(hits.length, 1);
    assert.equal(hits[0].symbol, "acquireBillingLock");
    assert.ok(hits[0].score >= 20);

    const rendered = formatSearchHits(hits, "redis lock");
    assert.ok(rendered.includes("src/billing/retry.ts:12-28::acquireBillingLock"));

    // JSONL search + project filter
    const jsonlPath = path.join(dir, "shared.jsonl");
    fs.writeFileSync(
      jsonlPath,
      JSON.stringify({
        project: "auth-api",
        id: "2026-12-26T11:00:00.000Z",
        mode: "agent-skill",
        branch: "main",
        commitSha: "222bbbb",
        diffSource: "last-commit",
        diffRange: "HEAD~1..HEAD",
        diffHash: "h2",
        riskLevel: "medium",
        files: ["src/auth.ts"],
        qa: [{ question: "Why fail closed?", answer: "Redis outage must reject refresh." }],
      }) + "\n",
      "utf8"
    );
    const jsonlItems = loadJsonlSearchables(jsonlPath);
    const filtered = searchQaItems([...items, ...jsonlItems], "redis", { project: "auth-api" });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].project, "auth-api");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FR-10 LLM adapter detects local Ollama and synthesizes grounded search answer", async () => {
  let seenPrompt = "";
  const server = http.createServer((req, res) => {
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
      return;
    }
    if (req.url === "/api/chat") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        const parsed = JSON.parse(body);
        seenPrompt = parsed.messages?.[1]?.content ?? "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            message: {
              content: "Redis NX lock prevents duplicate Stripe charges during concurrent retries [111aaaa].",
            },
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const provider = await detectLlmProvider({ localOnly: true, ollamaBaseUrl: baseUrl });
    assert.ok(provider);
    assert.equal(provider.provider, "ollama");
    assert.equal(provider.model, "qwen2.5-coder:7b");

    const answer = await synthesizeSearchAnswer(
      "Why Redis lock?",
      [
        {
          project: "payments-api",
          sessionId: "2026-12-26T10:00:00.000Z",
          branch: "feat/retry",
          commitSha: "111aaaa",
          riskLevel: "high",
          files: ["src/billing/retry.ts"],
          file: "src/billing/retry.ts",
          symbol: "acquireBillingLock",
          question: "Why use Redis NX lock?",
          answer: "Prevents duplicate Stripe charges on concurrent retries.",
          score: 25,
          matchedTerms: ["redis", "lock"],
        },
      ],
      provider
    );

    assert.ok(answer.includes("111aaaa"));
    assert.ok(seenPrompt.includes("acquireBillingLock"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("FR-6 buildDeliveryReport sanitizes secrets/custom terms, omits skipped Qs, and exports md & html", () => {
  const dir = makeTempDir("vinisa-report-");
  const now = new Date("2026-12-27T12:00:00.000Z");
  const since = parseSinceToDate("14d", now);

  try {
    appendSession(
      "acme-portal",
      "/tmp/acme-portal",
      {
        id: "2026-12-26T10:00:00.000Z",
        mode: "agent-skill",
        branch: "feat/checkout",
        commitSha: "999abcd",
        diffSource: "last-commit",
        diffRange: "HEAD~1..HEAD",
        diffHash: "h999",
        riskLevel: "high",
        files: ["src/billing/checkout.ts"],
        qa: [
          {
            file: "src/billing/checkout.ts",
            lines: "14-30",
            symbol: "capturePayment",
            question: "How does AcmeSecret handle <script>alert(1)</script>?",
            answer: "Validated server-side; internal key sk-1234567890abcdefghijklmnop never exposed.",
            needsReview: true,
          },
          {
            question: "Skipped internal question",
            answer: "",
            skipped: true,
          },
        ],
      },
      dir
    );

    const loaded = loadLocalReportSessions(dir, ["AcmeSecret"]);
    const report = buildDeliveryReport(loaded, {
      since,
      title: "Sprint 14 Client Verification",
      now,
    });

    assert.equal(report.totalProjects, 1);
    assert.equal(report.totalSessions, 1);
    assert.equal(report.totalQuestionsAnswered, 1);
    assert.equal(report.highRiskSessions, 1);
    assert.equal(report.needsReviewCount, 1);

    const md = formatDeliveryReportMarkdown(report);
    assert.ok(md.includes("# Sprint 14 Client Verification"));
    assert.ok(!md.includes("AcmeSecret"));
    assert.ok(!md.includes("sk-1234567890"));
    assert.ok(!md.includes("Skipped internal question"));
    assert.ok(md.includes("**[Needs Review]**"));

    const html = formatDeliveryReportHtml(report);
    assert.ok(html.includes("<title>Sprint 14 Client Verification</title>"));
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(!html.includes("AcmeSecret"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FR-11 SyncAdapter registry supports flat spreadsheet/webhook payloads and custom adapters", async () => {
  const dir = makeTempDir("vinisa-flat-");
  const session = {
    id: "2026-12-27T13:00:00.000Z",
    mode: "agent-skill",
    branch: "feat/sheets",
    commitSha: "777beef",
    diffSource: "last-commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "flat12345678",
    riskLevel: "medium",
    files: ["src/sync.ts"],
    qa: [
      {
        file: "src/sync.ts",
        lines: "40",
        symbol: "flattenSessionRows",
        question: "Why flatten rows?",
        answer: "Maps 1-to-1 to Google Sheets, Power Automate, and Zapier columns.",
        wordCount: 10,
      },
      {
        question: "Second question?",
        answer: "Unsure",
        needsReview: true,
        wordCount: 1,
      },
    ],
  };

  try {
    // 1. Flat rows helper
    const rows = flattenSessionRows("vinisa", dir, session);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].symbol, "flattenSessionRows");
    assert.equal(rows[0].needsReview, false);
    assert.equal(rows[1].needsReview, true);
    assert.equal(rows[1].file, "src/sync.ts");

    // 2. Flat JSONL sink writes 1 JSON line per Q&A row
    const flatJsonl = path.join(dir, "flat.jsonl");
    const jsonlRes = await syncSession("vinisa", dir, session, {
      type: "jsonl",
      payloadFormat: "flat",
      jsonlPath: flatJsonl,
    });
    assert.equal(jsonlRes.ok, true);
    const lines = fs.readFileSync(flatJsonl, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[0]).symbol, "flattenSessionRows");

    // 3. Flat HTTP sink posts { rows: [...] }
    let receivedBody = null;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        receivedBody = JSON.parse(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    try {
      const httpRes = await syncSession("vinisa", dir, session, {
        type: "http",
        payloadFormat: "flat",
        endpoint: `http://127.0.0.1:${addr.port}/sheets`,
      });
      assert.equal(httpRes.ok, true);
      assert.ok(Array.isArray(receivedBody?.rows));
      assert.equal(receivedBody.rows.length, 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // 4. Custom SyncAdapter registration
    registerSyncAdapter({
      id: "custom-mock",
      validate: () => null,
      push: async (ctx) => ({ attempted: true, ok: true, target: `mock://${ctx.project}` }),
    });
    const customRes = await syncSession("vinisa", dir, session, { type: "custom-mock" });
    assert.equal(customRes.ok, true);
    assert.equal(customRes.target, "mock://vinisa");

    // 5. VINISA_SYNC_URL preserves payloadFormat & tabName inside single http target
    process.env.VINISA_SYNC_URL = "https://script.google.com/macros/s/demo/exec?apiKey=k";
    try {
      const effective = resolveEffectiveSyncTargets({
        ...DEFAULT_CONFIG,
        syncTargets: {
          sheets: { type: "http", payloadFormat: "flat", tabName: "CustomTab", timeoutMs: 8000 },
        },
      });
      assert.equal(effective.sheets.type, "http");
      assert.equal(effective.sheets.payloadFormat, "flat");
      assert.equal(effective.sheets.tabName, "CustomTab");
      assert.equal(effective.sheets.timeoutMs, 8000);
      assert.equal(effective.sheets.endpoint, "https://script.google.com/macros/s/demo/exec?apiKey=k");
    } finally {
      delete process.env.VINISA_SYNC_URL;
    }

    // 6. Per-target project override + partial-failure retry skips already-synced targets
    assert.equal(getProjectName("/tmp/acme-web-worktree", "acme-web"), "acme-web");
    let targetACalls = 0;
    let targetBCalls = 0;
    registerSyncAdapter({
      id: "mock-a",
      validate: () => null,
      push: async () => {
        targetACalls += 1;
        return { attempted: true, ok: true, target: "a://ok" };
      },
    });
    registerSyncAdapter({
      id: "mock-b",
      validate: () => null,
      push: async () => {
        targetBCalls += 1;
        return { attempted: true, ok: targetBCalls > 1, error: targetBCalls === 1 ? "boom" : undefined };
      },
    });
    const multiSession = { ...session, syncResults: {} };
    const firstRun = await syncSessionTargets("acme-web", dir, multiSession, {
      a: { type: "mock-a" },
      b: { type: "mock-b" },
    });
    assert.equal(firstRun.a.ok, true);
    assert.equal(firstRun.b.ok, false);
    assert.equal(targetACalls, 1);
    assert.equal(targetBCalls, 1);

    // Retry with a already marked synced -> a must NOT be called again
    multiSession.syncResults = { a: { synced: true }, b: { synced: false, error: "boom" } };
    const retryRun = await syncSessionTargets("acme-web", dir, multiSession, {
      a: { type: "mock-a" },
      b: { type: "mock-b" },
    });
    assert.equal(retryRun.a.skipped, true);
    assert.equal(retryRun.b.ok, true);
    assert.equal(targetACalls, 1, "already-synced target must not receive duplicate push");
    assert.equal(targetBCalls, 2);

    const multiTest = await testSyncTargets(dir, { a: { type: "local" } });
    assert.equal(multiTest.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("testSyncAdapter verifies local, http (including ok:false rejection), and github-issue connectivity", async () => {
  const dir = makeTempDir("vinisa-test-adapter-");
  try {
    const localRes = await testSyncAdapter(dir, { type: "local" });
    assert.equal(localRes.ok, true);
    assert.match(localRes.message, /ready for work/i);

    const server = http.createServer((req, res) => {
      if (req.url === "/exec?apiKey=valid-key") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, inserted: 0 }));
        return;
      }
      if (req.url === "/exec?apiKey=bad-key") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized: invalid apiKey" }));
        return;
      }
      if (req.url === "/repos/mkgn/vinisa") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ full_name: "mkgn/vinisa" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const base = `http://127.0.0.1:${addr.port}`;
    process.env.TEST_ADAPTER_GH = "ghp_mock";

    try {
      const okHttp = await testSyncAdapter(dir, {
        type: "http",
        payloadFormat: "flat",
        endpoint: `${base}/exec?apiKey=valid-key`,
      });
      assert.equal(okHttp.ok, true);
      assert.match(okHttp.message, /ready for work/i);

      const badHttp = await testSyncAdapter(dir, {
        type: "http",
        payloadFormat: "flat",
        endpoint: `${base}/exec?apiKey=bad-key`,
      });
      assert.equal(badHttp.ok, false);
      assert.match(badHttp.error ?? "", /Unauthorized/);

      const okGh = await testSyncAdapter(dir, {
        type: "github-issue",
        repo: "mkgn/vinisa",
        endpoint: base,
        tokenEnv: "TEST_ADAPTER_GH",
      });
      assert.equal(okGh.ok, true);
      assert.match(okGh.message, /mkgn\/vinisa/);
    } finally {
      delete process.env.TEST_ADAPTER_GH;
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scanRepositoryPerCommit skips low-risk & cached commits and returns pending commits oldest-first", () => {
  const repo = initTempGitRepo("vinisa-per-commit-");
  const outDir = makeTempDir("vinisa-per-commit-out-");
  try {
    fs.mkdirSync(path.join(repo, "src", "auth"), { recursive: true });
    fs.writeFileSync(path.join(repo, "README.md"), "# Init\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "chore: initial readme"]);

    // Commit 1: High-risk auth change (will be marked already answered)
    fs.writeFileSync(
      path.join(repo, "src", "auth", "guard.ts"),
      "export function checkJwt(t: string) { return t.length > 0; }\n",
      "utf8"
    );
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "feat: add jwt guard"]);

    // Commit 2: Low-risk docs update (should be skippedLowRisk)
    fs.writeFileSync(path.join(repo, "README.md"), "# Init\nDocs updated.\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "docs: update readme"]);

    // Commit 3: Another high-risk auth change (should be pending)
    fs.writeFileSync(
      path.join(repo, "src", "auth", "guard.ts"),
      "export function checkJwt(t: string) { if (!t) throw new Error('missing'); return true; }\n",
      "utf8"
    );
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "fix: fail closed on empty jwt"]);

    // Pre-mark Commit 1 as already answered using its diffHash
    const commit1Sha = execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD~2"], {
      encoding: "utf8",
    }).trim();
    const commit1Scan = scanRepository({ repoPath: repo, commit: commit1Sha });
    appendSession(
      commit1Scan.project,
      commit1Scan.repoPath,
      {
        id: "2026-12-27T16:00:00.000Z",
        mode: "agent-skill",
        branch: commit1Scan.branch,
        commitSha: commit1Scan.commitSha,
        diffSource: "commit",
        diffRange: commit1Scan.diffRange,
        diffHash: commit1Scan.diffHash,
        riskLevel: commit1Scan.riskLevel,
        files: ["src/auth/guard.ts"],
        qa: [{ question: "Why?", answer: "Initial guard." }],
      },
      outDir
    );

    const perCommit = scanRepositoryPerCommit({ repoPath: repo, outDir });
    assert.equal(perCommit.mode, "per-commit");
    assert.equal(perCommit.alreadyAnsweredCount, 1);
    assert.equal(perCommit.skippedLowRiskCount, 2); // initial readme + docs commit
    assert.equal(perCommit.pendingCount, 1);
    assert.equal(perCommit.pendingCommits[0].commitMessages[0], "fix: fail closed on empty jwt");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("skillLevel resolves precedence (--level > VINISA_SKILL_LEVEL > .vinisa.json) and logs to Markdown/flat rows", () => {
  const prevEnv = process.env.VINISA_SKILL_LEVEL;
  try {
    delete process.env.VINISA_SKILL_LEVEL;
    const cfgWithMid = { ...DEFAULT_CONFIG, skillLevel: "mid" };
    assert.equal(resolveEffectiveSkillLevel(cfgWithMid), "mid");

    process.env.VINISA_SKILL_LEVEL = "junior";
    assert.equal(resolveEffectiveSkillLevel(cfgWithMid), "junior");
    assert.equal(resolveEffectiveSkillLevel(cfgWithMid, "intern"), "intern");
  } finally {
    if (prevEnv === undefined) delete process.env.VINISA_SKILL_LEVEL;
    else process.env.VINISA_SKILL_LEVEL = prevEnv;
  }

  const session = {
    id: "2026-12-28T14:00:00.000Z",
    mode: "agent-skill",
    branch: "main",
    commitSha: "abc1234",
    diffSource: "commit",
    diffRange: "HEAD~1..HEAD",
    diffHash: "111122223333",
    riskLevel: "high",
    skillLevel: "intern",
    files: ["src/hook.ts"],
    qa: [{ question: "Why separate thread?", answer: "Avoids blocking UI.", wordCount: 3 }],
  };

  const md = formatWalkthroughMarkdown(session);
  assert.ok(md.includes("Level: intern"));
  assert.ok(md.includes('"skillLevel":"intern"'));

  const rows = flattenSessionRows("sample-app", "/tmp/sample-app", session);
  assert.equal(rows[0].skillLevel, "intern");
});

test("generated SKILL.md includes help cheat sheet, chat routing, and skillLevel calibration", async () => {
  const dir = makeTempDir("vinisa-skill-help-");
  try {
    await initRepository({ repoPath: dir, preset: "standard" });
    const skill = fs.readFileSync(path.join(dir, ".agents", "skills", "vinisa", "SKILL.md"), "utf8");
    assert.ok(skill.includes("vinisa help"));
    assert.ok(skill.includes("Chat Subcommand Routing"));
    assert.ok(skill.includes("policy.skillLevel"));
    assert.ok(skill.includes("intern"));
    assert.ok(skill.includes("local-only by default"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("save is local-only by default, --sync opts in, --version prints v0.5.0, and unknown flags fail loudly", async () => {
  const repo = initTempGitRepo("vinisa-nosync-");
  const outDir = makeTempDir("vinisa-nosync-out-");
  let httpCalls = 0;
  const server = http.createServer((req, res) => {
    httpCalls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();

  try {
    // 1. --version
    const verOut = execFileSync("node", [path.resolve("dist/cli.js"), "--version"], {
      encoding: "utf8",
    });
    assert.equal(verOut.trim(), "vinisa v0.5.0-beta.2");

    // 2. strict: true rejects unknown flag with exit code 2
    let unknownExit = 0;
    try {
      execFileSync("node", [path.resolve("dist/cli.js"), "scan", repo, "--totally-unknown-flag"], {
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (err) {
      unknownExit = err.status;
    }
    assert.equal(unknownExit, 2, "unknown flag must fail loudly with exit code 2");

    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({
        project: "nosync-demo",
        syncTargets: {
          sheets: { type: "http", payloadFormat: "flat", endpoint: `http://127.0.0.1:${addr.port}/exec` },
        },
      }),
      "utf8"
    );
    fs.writeFileSync(path.join(repo, "app.ts"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);

    const qaFile = path.join(outDir, "qa.json");
    fs.writeFileSync(
      qaFile,
      JSON.stringify([{ question: "Why a=1?", answer: "Initial constant value for startup configuration." }]),
      "utf8"
    );

    // 3. save WITHOUT --sync makes 0 HTTP calls (local-only default)
    const defaultSaveOut = execFileSync(
      "node",
      [path.resolve("dist/cli.js"), "save", repo, "--last", "--qa-file", qaFile, "--out", outDir],
      { encoding: "utf8" }
    );
    assert.equal(httpCalls, 0, "default save must not call external HTTP target");
    assert.match(defaultSaveOut, /local-only/i);

    const log = loadProjectLog("nosync-demo", repo, outDir);
    assert.equal(log.sessions.length, 1);

    // 4. save WITH --sync opts in and pushes to configured target (async so parent HTTP server can respond)
    await execFileAsync(
      "node",
      [path.resolve("dist/cli.js"), "save", repo, "--last", "--qa-file", qaFile, "--out", outDir, "--sync"],
      { encoding: "utf8" }
    );
    assert.equal(httpCalls, 1, "save --sync must push to configured HTTP target");

    // 5. check --staged --mode warn exits 0 and prints recovery hint when staged file lacks receipt
    fs.writeFileSync(path.join(repo, "app.ts"), "export const a = 2;\nexport const b = 3;\n".repeat(10), "utf8");
    execFileSync("git", ["-C", repo, "add", "app.ts"]);
    const warnOut = execFileSync(
      "node",
      [path.resolve("dist/cli.js"), "check", repo, "--staged", "--out", outDir, "--mode", "warn"],
      { encoding: "utf8" }
    );
    assert.match(warnOut, /--staged/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("FR-11 analyze classifies depth (0-3), assigns gap tags, builds heat map, and refines via LLM", async () => {
  const now = new Date("2026-12-30T12:00:00.000Z");
  const sampleItems = [
    {
      project: "acme-web",
      sessionId: "2026-12-28T10:00:00.000Z",
      branch: "feat/reports",
      commitSha: "aaa1111",
      riskLevel: "high",
      files: ["src/Reports/ExportController.cs"],
      file: "src/Reports/ExportController.cs",
      symbol: "ExportAsync",
      question: "What prevents unauthorized users from exporting?",
      answer: "Unsure, AI generated this attribute.",
      needsReview: true,
    },
    {
      project: "acme-web",
      sessionId: "2026-12-28T11:00:00.000Z",
      branch: "feat/reports",
      commitSha: "bbb2222",
      riskLevel: "high",
      files: ["src/Auth/TokenService.cs"],
      file: "src/Auth/TokenService.cs",
      symbol: "RefreshAsync",
      question: "How are concurrent token refreshes handled?",
      answer: "It acquires a Redis lock before rotating tokens so duplicate requests fail closed on timeout.",
      needsReview: false,
    },
    {
      project: "payments-api",
      sessionId: "2026-12-29T09:00:00.000Z",
      branch: "main",
      commitSha: "ccc3333",
      riskLevel: "medium",
      files: ["src/db/migration.sql"],
      file: "src/db/migration.sql",
      question: "Is this migration reversible?",
      answer: "Updates schema.",
      needsReview: false,
    },
    {
      project: "OldProject",
      sessionId: "2026-09-01T00:00:00.000Z",
      branch: "main",
      commitSha: "old0000",
      riskLevel: "low",
      files: ["a.ts"],
      question: "Old?",
      answer: "Outside 30d window.",
      needsReview: true,
    },
  ];

  // Heuristic depth scoring check
  const c0 = classifyItemHeuristic(sampleItems[0]);
  assert.equal(c0.depth, 0);
  assert.ok(c0.gapTags.includes("security-auth"));
  assert.ok(c0.gapTags.includes("ai-delegation"));

  const c3 = classifyItemHeuristic(sampleItems[1]);
  assert.equal(c3.depth, 3);
  assert.ok(c3.gapTags.includes("concurrency"));

  const report = buildSkillGapReport(sampleItems, { since: "30d", now });
  assert.equal(report.totalItems, 3, "should exclude item outside 30d window");
  assert.equal(report.needsReviewCount, 1);
  assert.equal(report.depthDistribution[0], 1);
  assert.equal(report.depthDistribution[1], 1);
  assert.equal(report.depthDistribution[3], 1);
  assert.ok(report.topGapTags.some((t) => t.tag === "security-auth"));
  assert.ok(report.topGapTags.some((t) => t.tag === "sql-migrations"));
  assert.ok(report.recommendations.length >= 1);

  const md = formatSkillGapMarkdown(report);
  assert.ok(md.includes("# Vinisa Skill-Gap & Training Insights"));
  assert.ok(md.includes("## Team Skill Heat Map"));
  assert.ok(md.includes("Suggested Training Sessions"));
  assert.ok(!md.includes("OldProject"));

  // Mock Ollama LLM batch refinement
  const server = http.createServer((req, res) => {
    if (req.url === "/api/chat") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            message: {
              content: '[{"i":0,"depth":0,"tags":["security-auth","architecture-boundaries"]}]',
            },
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  try {
    const refined = await refineItemsWithLlm(report.items.slice(0, 1), {
      provider: "ollama",
      endpoint: `http://127.0.0.1:${addr.port}/api/chat`,
      model: "qwen2.5-coder:7b",
    });
    assert.equal(refined.refinedCount, 1);
    assert.equal(refined.items[0].source, "llm");
    assert.deepEqual(refined.items[0].gapTags, ["security-auth", "architecture-boundaries"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("upgradeRepository migrates legacy sync key, sets schemaVersion, and preserves hook mode", async () => {
  const repo = initTempGitRepo("vinisa-upgrade-");
  try {
    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({
        project: "legacy-app",
        sync: { type: "http", payloadFormat: "flat", timeoutMs: 5000 },
      }),
      "utf8"
    );
    installHook(repo, "pre-commit", "npx --yes github:mkgn/vinisa#v0.4.0", "require");

    const res = await upgradeRepository({ repoPath: repo });
    assert.equal(res.configMigration, "migrated");
    assert.equal(res.hooks.length, 1);
    assert.equal(res.hooks[0].mode, "require");

    const cfg = JSON.parse(fs.readFileSync(path.join(repo, ".vinisa.json"), "utf8"));
    assert.equal(cfg.schemaVersion, 1);
    assert.equal(cfg.sync, undefined);
    assert.equal(cfg.syncTargets.default.type, "http");
    assert.equal(cfg.syncTargets.default.payloadFormat, "flat");

    const hookText = fs.readFileSync(res.hooks[0].hookPath, "utf8");
    assert.ok(hookText.includes("--mode require"));
    assert.ok(hookText.includes("npx --yes vinisa-cli"));

    // Untracked-files hint on fresh repo
    fs.writeFileSync(path.join(repo, "new-file.ts"), "export const x = 1;\n", "utf8");
    const scanRes = scanRepository({ repoPath: repo });
    assert.equal(scanRes.skippedLowRisk, true);
    assert.match(scanRes.skipReason ?? "", /untracked/i);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("HQ readiness: whole-object syncTargets lock, scoped auth, ETag 304, remote skills cache, and offline fallback", async () => {
  const repo = initTempGitRepo("vinisa-hq-");
  const prevHqToken = process.env.VINISA_HQ_TOKEN;
  const prevGhToken = process.env.GITHUB_TOKEN;
  const seenAuth = [];
  const seenIfNoneMatch = [];
  let mode = "ok";

  const server = http.createServer((req, res) => {
    seenAuth.push(req.headers.authorization ?? "");
    seenIfNoneMatch.push(req.headers["if-none-match"] ?? "");
    if (mode === "down") {
      req.socket.destroy();
      return;
    }
    if (mode === "304" && req.headers["if-none-match"] === '"etag-v1"') {
      res.writeHead(304, { etag: '"etag-v1"' });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json", etag: '"etag-v1"' });
    res.end(
      JSON.stringify({
        lockedKeys: ["syncTargets"],
        policyCacheTtlSec: 0,
        skillVersionHash: "sha256:skill-v1",
        skillOverrides: [
          {
            id: "dotnet-razor",
            content: "# DotNet Razor Skill\nCheck DI lifetimes.\n",
          },
        ],
        syncTargets: {
          hq: {
            type: "http",
            endpoint: `http://127.0.0.1:${server.address().port}/api/v1/sessions`,
            tokenEnv: "VINISA_HQ_TOKEN",
          },
        },
      })
    );
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const policyUrl = `http://127.0.0.1:${port}/api/v1/projects/demo/policy`;

  try {
    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({
        schemaVersion: 1,
        project: "demo",
        extends: policyUrl,
        policyCacheTtlSec: 0,
        syncTargets: {
          localIssues: { type: "github-issue", repo: "org/demo" },
        },
      }),
      "utf8"
    );

    // 1. Only VINISA_HQ_TOKEN should be sent, never GITHUB_TOKEN.
    delete process.env.VINISA_HQ_TOKEN;
    process.env.GITHUB_TOKEN = "ghp_should_not_leak";
    const loaded1 = await loadRepoConfigWithExtends(repo);
    assert.equal(seenAuth[0], "");
    assert.equal(loaded1.source, "remote+local");
    assert.deepEqual(Object.keys(loaded1.config.syncTargets ?? {}), ["hq"]);
    assert.equal(loaded1.skillVersionHash, "sha256:skill-v1");
    assert.equal(loaded1.remoteSkills?.length, 1);
    assert.ok(fs.existsSync(loaded1.remoteSkills[0].path));
    assert.match(fs.readFileSync(loaded1.remoteSkills[0].path, "utf8"), /Check DI lifetimes/);

    // 2. Backdate cache so CLI re-fetches with VINISA_HQ_TOKEN and sends If-None-Match.
    const cachePath = path.join(repo, ".git", "vinisa-policy-cache.json");
    const backdate = () => {
      const entry = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      entry.fetchedAt = Date.now() - 120_000;
      fs.writeFileSync(cachePath, JSON.stringify(entry), "utf8");
    };
    backdate();
    process.env.VINISA_HQ_TOKEN = "hq_secret_123";
    mode = "304";
    const loaded2 = await loadRepoConfigWithExtends(repo);
    assert.equal(seenAuth[1], "Bearer hq_secret_123");
    assert.equal(seenIfNoneMatch[1], '"etag-v1"');
    assert.equal(loaded2.source, "remote+local");
    assert.deepEqual(Object.keys(loaded2.config.syncTargets ?? {}), ["hq"]);

    // 3. Offline fallback uses stale cache and marks source as remote-cached.
    backdate();
    mode = "down";
    const loaded3 = await loadRepoConfigWithExtends(repo);
    assert.equal(loaded3.source, "remote-cached");
    assert.deepEqual(Object.keys(loaded3.config.syncTargets ?? {}), ["hq"]);
  } finally {
    if (prevHqToken === undefined) delete process.env.VINISA_HQ_TOKEN;
    else process.env.VINISA_HQ_TOKEN = prevHqToken;
    if (prevGhToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevGhToken;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("vinisa link writes mocked remote extends config and vinisa sync --since filters old sessions", async () => {
  const repo = initTempGitRepo("vinisa-link-");
  const cliPath = path.resolve("dist/cli.js");
  const received = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const linkOut = execFileSync(
      process.execPath,
      [cliPath, "link", repo, "--server", "http://localhost:8787", "--project", "acme-web", "--mock"],
      { encoding: "utf8" }
    );
    const linkJson = JSON.parse(linkOut);
    assert.equal(linkJson.linked, true);
    assert.equal(linkJson.mocked, true);
    assert.equal(linkJson.extends, "http://localhost:8787/api/v1/projects/acme-web/policy");

    const cfg = JSON.parse(fs.readFileSync(path.join(repo, ".vinisa.json"), "utf8"));
    assert.equal(cfg.extends, "http://localhost:8787/api/v1/projects/acme-web/policy");

    // Replace with direct local HTTP sink (no extends fetch) to test --since backfill filter.
    fs.writeFileSync(
      path.join(repo, ".vinisa.json"),
      JSON.stringify({
        schemaVersion: 1,
        project: "acme-web",
        syncTargets: {
          hq: { type: "http", endpoint: `http://127.0.0.1:${port}/api/v1/sessions` },
        },
      }),
      "utf8"
    );
    const oldId = new Date(Date.now() - 45 * 86400_000).toISOString();
    const recentId = new Date(Date.now() - 2 * 86400_000).toISOString();
    fs.writeFileSync(
      path.join(repo, "acme-web.json"),
      JSON.stringify({
        project: "acme-web",
        repoPath: repo,
        sessions: [
          {
            id: oldId,
            mode: "agent-skill",
            branch: "main",
            commitSha: "aaa1111",
            diffSource: "staged",
            diffRange: "staged",
            diffHash: "oldhash",
            riskLevel: "medium",
            files: ["old.ts"],
            qa: [{ question: "Old Q?", answer: "Old answer explaining logic cleanly." }],
          },
          {
            id: recentId,
            mode: "agent-skill",
            branch: "main",
            commitSha: "bbb2222",
            diffSource: "staged",
            diffRange: "staged",
            diffHash: "recenthash",
            riskLevel: "high",
            files: ["recent.ts"],
            qa: [{ question: "Recent Q?", answer: "Recent answer explaining invariants clearly." }],
          },
        ],
      }),
      "utf8"
    );

    const { stdout: syncOut } = await execFileAsync(
      process.execPath,
      [cliPath, "sync", repo, "--since", "7d"],
      { encoding: "utf8" }
    );
    const syncJson = JSON.parse(syncOut);
    assert.equal(syncJson.pendingChecked, 1);
    assert.equal(syncJson.syncedCount, 1);
    assert.equal(received.length, 1);
    assert.equal(received[0].session.diffHash, "recenthash");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("dynamic question budget expands softMax -> hardMax on 30 .cs + 10 .razor heavy commit and discounts generated noise", () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    questionMode: "adaptive",
    maxQuestions: 8,
    adaptiveQuestions: {
      base: 2,
      perNewUnits: 4,
      perNewFiles: 3,
      perModifiedFiles: 8,
      perHighRiskFile: 1,
      churnTiers: [200, 600, 1500],
      layerSpreadMax: 3,
      min: 1,
      softMax: 8,
      hardMax: 14,
      megaCommitFiles: 15,
      megaCommitChurn: 800,
    },
  };

  // Heavy commit: 30 .cs + 10 .razor (12 new, 28 modified, 1100 LOC, 4 layers, 16 units, 2 high-risk)
  const heavy = computeQuestionBudget(cfg, {
    newFiles: 12,
    modifiedFiles: 28,
    totalAddedUnits: 16,
    effectiveAdditions: 1100,
    layerCount: 4,
    highRiskFileCount: 2,
  });
  assert.equal(heavy.isMegaCommit, true);
  assert.equal(heavy.activeCap, 14);
  assert.equal(heavy.recommendedQuestions, 14);
  assert.equal(heavy.tier, "heavy");
  assert.equal(
    heavy.questionPlan.architecture + heavy.questionPlan.riskDeepDive + heavy.questionPlan.spotCheck,
    14
  );
  assert.ok(heavy.questionBreakdown.includes("expanded cap 8->14"));

  // Small commit stays small and within softMax
  const small = computeQuestionBudget(cfg, {
    newFiles: 1,
    modifiedFiles: 1,
    totalAddedUnits: 2,
    effectiveAdditions: 40,
    layerCount: 1,
    highRiskFileCount: 0,
  });
  assert.equal(small.isMegaCommit, false);
  assert.equal(small.activeCap, 8);
  assert.equal(small.tier, "small");
  assert.equal(small.recommendedQuestions, 2);

  // Generated files (*.Designer.cs, *.g.cs) should not trigger mega-commit expansion during scan
  const repo = initTempGitRepo("vinisa-noise-");
  try {
    fs.writeFileSync(path.join(repo, "README.md"), "# app\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "README.md"]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);

    const bigGenerated = Array.from({ length: 900 }, (_, i) => `// line ${i}`).join("\n") + "\n";
    fs.writeFileSync(path.join(repo, "MainForm.Designer.cs"), bigGenerated, "utf8");
    fs.writeFileSync(path.join(repo, "Generated.g.cs"), bigGenerated, "utf8");
    fs.writeFileSync(path.join(repo, "OrderService.cs"), "public class OrderService { public void Run() {} }\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "-A"]);

    const scanRes = scanRepository({ repoPath: repo, staged: true });
    assert.equal(Boolean(scanRes.policy.isMegaCommit), false);
    assert.equal(scanRes.changedFiles.find((f) => f.path === "OrderService.cs")?.status, "A");
    assert.ok(scanRes.policy.questionPlan);
    assert.equal(scanRes.policy.tier, "small");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("tiered SKILL.md and stack skill packs detect dotnet-razor, preserve edits, inline idempotently, and populate activeStacks", async () => {
  const repo = initTempGitRepo("vinisa-stacks-");
  try {
    fs.writeFileSync(path.join(repo, "App.csproj"), "<Project></Project>\n", "utf8");
    fs.writeFileSync(path.join(repo, "README.md"), "# app\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "-A"]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);

    const initRes = await initRepository({
      repoPath: repo,
      preset: "standard",
      inlineStacks: true,
    });
    assert.ok(initRes.files.some((f) => f.file === ".vinisa/stacks/dotnet-razor.md" && f.status === "created"));

    const skillMd = fs.readFileSync(path.join(repo, ".agents", "skills", "vinisa", "SKILL.md"), "utf8");
    assert.match(skillMd, /Tier 1 — `small`/);
    assert.match(skillMd, /Tier 2 — `medium`/);
    assert.match(skillMd, /Tier 3 — `heavy`/);
    assert.match(skillMd, /vinisa:stack:dotnet-razor/);

    // Custom edit in local stack pack must be preserved on update-skills / upgrade without --force
    const stackFile = path.join(repo, ".vinisa", "stacks", "dotnet-razor.md");
    fs.writeFileSync(stackFile, "# Custom Team Razor Rules\n", "utf8");
    const upgradeRes = await upgradeRepository({ repoPath: repo, inlineStacks: true });
    assert.ok(upgradeRes.files.some((f) => f.file === ".vinisa/stacks/dotnet-razor.md" && f.status === "kept"));
    assert.equal(fs.readFileSync(stackFile, "utf8"), "# Custom Team Razor Rules\n");

    // Inline injection is idempotent (exactly one marker start)
    const skillMd2 = fs.readFileSync(path.join(repo, ".agents", "skills", "vinisa", "SKILL.md"), "utf8");
    assert.equal((skillMd2.match(/<!-- >>> vinisa:stack:dotnet-razor >>> -->/g) ?? []).length, 1);

    // Stage a .razor file and confirm scan populates policy.activeStacks
    fs.writeFileSync(path.join(repo, "Checkout.razor"), "@page \"/checkout\"\n<h1>Checkout</h1>\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "Checkout.razor"]);
    const scanRes = scanRepository({ repoPath: repo, staged: true });
    assert.ok(scanRes.policy.activeStacks?.some((s) => s.id === "dotnet-razor" && s.source === "local"));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
