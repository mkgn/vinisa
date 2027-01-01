import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CLI_RUNNER } from "./presets.js";
const MARKER_START = "# >>> vinisa >>>";
const MARKER_END = "# <<< vinisa <<<";
function resolveHooksDir(repoRoot) {
    try {
        const out = execFileSync("git", ["-C", repoRoot, "rev-parse", "--git-path", "hooks"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (out) {
            return path.isAbsolute(out) ? out : path.resolve(repoRoot, out);
        }
    }
    catch {
        // Fallback to standard .git/hooks path.
    }
    return path.join(repoRoot, ".git", "hooks");
}
function buildDefaultRunnerLines(args, missingBehavior) {
    const npxCmdRunner = DEFAULT_CLI_RUNNER.replace(/^npx\b/, "npx.cmd");
    const lines = [
        `if command -v vinisa >/dev/null 2>&1; then`,
        `  vinisa ${args}`,
        `elif npx.cmd --version >/dev/null 2>&1; then`,
        `  ${npxCmdRunner} ${args}`,
        `elif command -v npx >/dev/null 2>&1; then`,
        `  ${DEFAULT_CLI_RUNNER} ${args}`,
        `else`,
        `  echo "[vinisa] Neither vinisa nor npx found on PATH (skipping hook)."`,
    ];
    lines.push(missingBehavior === "require" ? `  exit 1` : `  exit 0`);
    lines.push(`fi`);
    return lines;
}
function buildHookBlock(hookType, customRunner, mode = "warn") {
    const isPostCommit = hookType === "post-commit";
    const runnerInvocation = (cmd) => `${cmd}`;
    if (isPostCommit) {
        const syncCmd = customRunner && customRunner.trim()
            ? `${runnerInvocation(customRunner.trim())} sync .`
            : null;
        const lines = [
            MARKER_START,
            `# Non-blocking post-commit sync (opt-out: VINISA_SKIP_SYNC=1 or VINISA_SKIP_HOOK=1).`,
            `if [ "\${VINISA_SKIP_HOOK:-0}" = "1" ] || [ "\${VINISA_SKIP_SYNC:-0}" = "1" ] || [ "\${VINISA_NO_SYNC:-0}" = "1" ]; then`,
            `  echo "[vinisa post-commit] Skipped by environment flag."`,
            `  exit 0`,
            `fi`,
            `echo "[vinisa post-commit] Syncing pending local receipts... (non-blocking; opt-out: VINISA_SKIP_SYNC=1)"`,
        ];
        if (syncCmd) {
            lines.push(syncCmd);
        }
        else {
            lines.push(...buildDefaultRunnerLines("sync .", "warn"));
        }
        lines.push(`exit 0`, MARKER_END);
        return lines.join("\n");
    }
    const targetFlag = hookType === "pre-commit" ? "--staged" : "";
    const checkArgs = ["check", ".", targetFlag, "--mode", mode].filter(Boolean).join(" ");
    const lines = [
        MARKER_START,
        `# Non-interactive check (${mode} mode; bypass: VINISA_SKIP_HOOK=1).`,
        `if [ "\${VINISA_SKIP_HOOK:-0}" = "1" ]; then`,
        `  echo "[vinisa ${hookType}] Skipped (VINISA_SKIP_HOOK=1)."`,
        `  exit 0`,
        `fi`,
        `echo "[vinisa ${hookType}] Checking ${hookType === "pre-commit" ? "staged diff" : "branch diff"} (${mode} mode; bypass: VINISA_SKIP_HOOK=1)..."`,
    ];
    if (customRunner && customRunner.trim()) {
        lines.push(`${runnerInvocation(customRunner.trim())} ${checkArgs}`);
    }
    else {
        lines.push(...buildDefaultRunnerLines(checkArgs, mode));
    }
    lines.push(`status=$?`, `if [ $status -ne 0 ]; then`, `  exit $status`, `fi`, MARKER_END);
    return lines.join("\n");
}
const BLOCK_REGEX = new RegExp(`${MARKER_START}[\\s\\S]*?${MARKER_END}\\r?\\n?`, "m");
export function installHook(repoRoot, hookType, customRunner, mode = "warn") {
    const hooksDir = resolveHooksDir(repoRoot);
    if (!fs.existsSync(hooksDir)) {
        fs.mkdirSync(hooksDir, { recursive: true });
    }
    const hookPath = path.join(hooksDir, hookType);
    const block = buildHookBlock(hookType, customRunner, mode);
    if (!fs.existsSync(hookPath)) {
        fs.writeFileSync(hookPath, `#!/bin/sh\n\n${block}\n`, { encoding: "utf8", mode: 0o755 });
        return { action: "installed", hookType, ...(hookType !== "post-commit" ? { mode } : {}), hookPath };
    }
    const existing = fs.readFileSync(hookPath, "utf8");
    if (BLOCK_REGEX.test(existing)) {
        const updated = existing.replace(BLOCK_REGEX, `${block}\n`);
        fs.writeFileSync(hookPath, updated, { encoding: "utf8", mode: 0o755 });
        return { action: "updated", hookType, ...(hookType !== "post-commit" ? { mode } : {}), hookPath };
    }
    const separator = existing.endsWith("\n") ? "\n" : "\n\n";
    fs.writeFileSync(hookPath, `${existing}${separator}${block}\n`, { encoding: "utf8", mode: 0o755 });
    return { action: "installed", hookType, ...(hookType !== "post-commit" ? { mode } : {}), hookPath };
}
export function uninstallHook(repoRoot, hookType) {
    const hookPath = path.join(resolveHooksDir(repoRoot), hookType);
    if (!fs.existsSync(hookPath)) {
        return { action: "not-found", hookType, hookPath };
    }
    const existing = fs.readFileSync(hookPath, "utf8");
    if (!BLOCK_REGEX.test(existing)) {
        return { action: "not-found", hookType, hookPath };
    }
    const updated = existing.replace(BLOCK_REGEX, "").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
    const onlyShebang = updated.trim() === "#!/bin/sh" || updated.trim() === "";
    if (onlyShebang) {
        fs.unlinkSync(hookPath);
    }
    else {
        fs.writeFileSync(hookPath, updated, { encoding: "utf8", mode: 0o755 });
    }
    return { action: "uninstalled", hookType, hookPath };
}
export function upgradeInstalledHooks(repoRoot, customRunner) {
    const hooksDir = resolveHooksDir(repoRoot);
    const results = [];
    const hookTypes = ["pre-commit", "pre-push", "post-commit"];
    for (const hookType of hookTypes) {
        const hookPath = path.join(hooksDir, hookType);
        if (!fs.existsSync(hookPath))
            continue;
        const existing = fs.readFileSync(hookPath, "utf8");
        const match = BLOCK_REGEX.exec(existing);
        if (!match)
            continue;
        const detectedMode = match[0].includes("--mode require") ? "require" : "warn";
        results.push(installHook(repoRoot, hookType, customRunner, detectedMode));
    }
    return results;
}
