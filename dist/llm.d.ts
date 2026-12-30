import type { SearchHit } from "./search.js";
export type LlmProviderName = "ollama" | "lmstudio" | "openai" | "anthropic" | "gemini" | "openrouter" | "custom";
export interface DetectedLlmProvider {
    provider: LlmProviderName;
    endpoint: string;
    model: string;
    apiKey?: string;
}
export interface DetectLlmOptions {
    localOnly?: boolean;
    model?: string;
    ollamaBaseUrl?: string;
    lmStudioBaseUrl?: string;
}
export declare function detectLlmProvider(options?: DetectLlmOptions): Promise<DetectedLlmProvider | null>;
export declare function completeLlmPrompt(target: DetectedLlmProvider, system: string, prompt: string, timeoutMs?: number): Promise<string>;
export declare function synthesizeSearchAnswer(query: string, hits: SearchHit[], provider: DetectedLlmProvider): Promise<string>;
