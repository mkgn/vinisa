export type HookType = "pre-commit" | "pre-push" | "post-commit";
export type HookMode = "warn" | "require";
export interface HookResult {
    action: "installed" | "updated" | "uninstalled" | "not-found";
    hookType: HookType;
    mode?: HookMode;
    hookPath: string;
}
export declare function installHook(repoRoot: string, hookType: HookType, customRunner?: string, mode?: HookMode): HookResult;
export declare function uninstallHook(repoRoot: string, hookType: HookType): HookResult;
export declare function upgradeInstalledHooks(repoRoot: string, customRunner?: string): HookResult[];
