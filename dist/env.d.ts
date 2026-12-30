/**
 * Loads KEY=VALUE pairs from `<dir>/.env` into `process.env` without overwriting
 * variables that are already set. Never logs or prints secret values.
 */
export declare function loadLocalEnv(dir?: string): boolean;
