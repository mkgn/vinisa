import fs from "node:fs";
import path from "node:path";
/**
 * Loads KEY=VALUE pairs from `<dir>/.env` into `process.env` without overwriting
 * variables that are already set. Never logs or prints secret values.
 */
export function loadLocalEnv(dir = process.cwd()) {
    const envPath = path.join(dir, ".env");
    if (!fs.existsSync(envPath))
        return false;
    const content = fs.readFileSync(envPath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#"))
            continue;
        const eqIndex = line.indexOf("=");
        if (eqIndex <= 0)
            continue;
        const key = line.slice(0, eqIndex).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
            continue;
        if (process.env[key] !== undefined && process.env[key] !== "")
            continue;
        let value = line.slice(eqIndex + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
            (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
            value = value.slice(1, -1);
        }
        process.env[key] = value;
    }
    return true;
}
