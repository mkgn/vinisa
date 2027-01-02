import fs from "node:fs";
import path from "node:path";
import { CONFIG_FILE_NAME, CURRENT_SCHEMA_VERSION, isAllowedRemoteUrl, parseConfigObject } from "./config.js";
import { upgradeInstalledHooks, type HookResult } from "./hook.js";
import {
  buildAgentsSnippet,
  buildCopilotInstructionsSnippet,
  buildCursorRuleMdc,
  buildDefaultSkillMd,
  DEFAULT_CLI_RUNNER,
  getPresetConfig,
} from "./presets.js";
import {
  detectRepoStacks,
  injectInlineStackBlocks,
  installStackPacks,
} from "./stacks.js";
import type { PresetName } from "./types.js";

const MD_MARKER_START = "<!-- >>> vinisa >>> -->";
const MD_MARKER_END = "<!-- <<< vinisa <<< -->";
const MD_BLOCK_REGEX = new RegExp(`${MD_MARKER_START}[\\s\\S]*?${MD_MARKER_END}\\r?\\n?`, "m");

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

function upsertMarkedMarkdown(filePath: string, snippet: string): "created" | "updated" {
  const block = `${MD_MARKER_START}\n${snippet.trim()}\n${MD_MARKER_END}`;
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `${block}\n`, "utf8");
    return "created";
  }

  const existing = fs.readFileSync(filePath, "utf8");
  if (MD_BLOCK_REGEX.test(existing)) {
    const next = existing.replace(MD_BLOCK_REGEX, `${block}\n`);
    fs.writeFileSync(filePath, next, "utf8");
    return "updated";
  }

  const sep = existing.endsWith("\n") ? "\n" : "\n\n";
  fs.writeFileSync(filePath, `${existing}${sep}${block}\n`, "utf8");
  return "updated";
}

function writeDirectFile(filePath: string, content: string, overwrite: boolean): "created" | "updated" | "kept" {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const exists = fs.existsSync(filePath);
  if (exists && !overwrite) {
    return "kept";
  }
  fs.writeFileSync(filePath, content, "utf8");
  return exists ? "updated" : "created";
}

async function fetchText(url: string): Promise<string | null> {
  if (!isAllowedRemoteUrl(url)) {
    throw new Error(`Remote URL must use HTTPS (or localhost for testing): ${url}`);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  const headers: Record<string, string> = {};
  const token = process.env.VINISA_SYNC_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) return null;
    return await res.text();
  } finally {
    clearTimeout(timeout);
  }
}

export async function initRepository(options: InitOptions): Promise<InitResult> {
  const repoPath = path.resolve(options.repoPath);
  const preset: PresetName = options.preset ?? "standard";
  const runner = options.runner?.trim() || DEFAULT_CLI_RUNNER;
  const files: InitFileOutcome[] = [];

  let configObj: import("./types.js").ReceiptConfig = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...getPresetConfig(preset),
  };
  let skillContent = buildDefaultSkillMd(runner);
  let remoteSkillFetched = false;

  if (options.fromUrl) {
    const cleanBase = options.fromUrl.trim().replace(/\/+$/, "");
    const isDirectJson = /\.json$/i.test(cleanBase);
    const configUrl = isDirectJson ? cleanBase : `${cleanBase}/.vinisa.json`;
    const skillUrl = isDirectJson ? null : `${cleanBase}/SKILL.md`;

    if (!options.skillsOnly) {
      const rawCfg = await fetchText(configUrl);
      if (!rawCfg) {
        throw new Error(`Could not fetch remote config from ${configUrl}`);
      }
      const parsed = JSON.parse(rawCfg) as Record<string, unknown>;
      configObj = parseConfigObject(parsed, configObj);
    }

    if (skillUrl) {
      const remoteSkill = await fetchText(skillUrl);
      if (remoteSkill && remoteSkill.trim().length > 0) {
        skillContent = remoteSkill;
        remoteSkillFetched = true;
      }
    }
  }

  // 1. .vinisa.json (unless skillsOnly)
  if (!options.skillsOnly) {
    const cfgPath = path.join(repoPath, CONFIG_FILE_NAME);
    const cfgStatus = writeDirectFile(
      cfgPath,
      `${JSON.stringify(configObj, null, 2)}\n`,
      Boolean(options.force || options.fromUrl)
    );
    files.push({ file: CONFIG_FILE_NAME, status: cfgStatus });
  }

  // Determine target stacks (explicit --stacks > auto-detect)
  const resolvedStacks =
    options.stacks && options.stacks.length > 0
      ? options.stacks.includes("auto")
        ? detectRepoStacks(repoPath)
        : options.stacks
      : detectRepoStacks(repoPath);

  if (options.inlineStacks && resolvedStacks.length > 0) {
    skillContent = injectInlineStackBlocks(skillContent, resolvedStacks);
  }

  // 2. Universal Agent Skill (.agents/skills/vinisa/SKILL.md)
  const universalSkillPath = path.join(repoPath, ".agents", "skills", "vinisa", "SKILL.md");
  files.push({
    file: ".agents/skills/vinisa/SKILL.md",
    status: writeDirectFile(universalSkillPath, skillContent, true),
  });

  // 2b. Local stack packs (.vinisa/stacks/<stack>.md) — preserve user edits unless --force
  if (resolvedStacks.length > 0) {
    const stackOutcomes = installStackPacks(repoPath, resolvedStacks, Boolean(options.force));
    files.push(...stackOutcomes);
  }

  // 3. Cursor rule (.cursor/rules/vinisa.mdc)
  const cursorRulePath = path.join(repoPath, ".cursor", "rules", "vinisa.mdc");
  files.push({
    file: ".cursor/rules/vinisa.mdc",
    status: writeDirectFile(cursorRulePath, buildCursorRuleMdc(runner), true),
  });

  // 4. AGENTS.md (marker-safe upsert)
  const agentsPath = path.join(repoPath, "AGENTS.md");
  files.push({
    file: "AGENTS.md",
    status: upsertMarkedMarkdown(agentsPath, buildAgentsSnippet(runner)),
  });

  // 5. GitHub Copilot instructions (if .github/ exists or --all)
  const githubDir = path.join(repoPath, ".github");
  if (options.allIdes || fs.existsSync(githubDir)) {
    const copilotPath = path.join(githubDir, "copilot-instructions.md");
    files.push({
      file: ".github/copilot-instructions.md",
      status: upsertMarkedMarkdown(copilotPath, buildCopilotInstructionsSnippet(runner)),
    });
  }

  return {
    repoPath,
    preset,
    ...(options.fromUrl ? { fromUrl: options.fromUrl } : {}),
    ...(options.fromUrl ? { remoteSkillFetched } : {}),
    files,
  };
}

export interface UpgradeResult {
  repoPath: string;
  configMigration: "migrated" | "up-to-date" | "not-found";
  configChanges: string[];
  files: InitFileOutcome[];
  hooks: HookResult[];
}

export async function upgradeRepository(options: {
  repoPath: string;
  fromUrl?: string;
  runner?: string;
  allIdes?: boolean;
  stacks?: string[];
  inlineStacks?: boolean;
}): Promise<UpgradeResult> {
  const repoPath = path.resolve(options.repoPath);
  const cfgPath = path.join(repoPath, CONFIG_FILE_NAME);
  let configMigration: UpgradeResult["configMigration"] = "not-found";
  const configChanges: string[] = [];

  if (fs.existsSync(cfgPath)) {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...raw };
    let changed = false;

    if (next.schemaVersion !== CURRENT_SCHEMA_VERSION) {
      next.schemaVersion = CURRENT_SCHEMA_VERSION;
      configChanges.push(`set schemaVersion=${CURRENT_SCHEMA_VERSION}`);
      changed = true;
    }

    if (next.sync !== undefined) {
      if (next.syncTargets === undefined && next.sync && typeof next.sync === "object" && !Array.isArray(next.sync)) {
        next.syncTargets = { default: next.sync };
        configChanges.push('migrated legacy "sync" -> "syncTargets.default"');
      } else {
        configChanges.push('removed deprecated "sync" key (syncTargets already present)');
      }
      delete next.sync;
      changed = true;
    }

    if (changed) {
      const ordered = { schemaVersion: CURRENT_SCHEMA_VERSION, ...next };
      fs.writeFileSync(cfgPath, `${JSON.stringify(ordered, null, 2)}\n`, "utf8");
      configMigration = "migrated";
    } else {
      configMigration = "up-to-date";
    }
  }

  const skillResult = await initRepository({
    repoPath,
    fromUrl: options.fromUrl,
    runner: options.runner,
    allIdes: options.allIdes,
    skillsOnly: true,
    stacks: options.stacks,
    inlineStacks: options.inlineStacks,
  });

  const hooks = upgradeInstalledHooks(repoPath, options.runner);

  return {
    repoPath,
    configMigration,
    configChanges,
    files: skillResult.files,
    hooks,
  };
}
