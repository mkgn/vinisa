import type { SearchHit } from "./search.js";

export type LlmProviderName =
  | "ollama"
  | "lmstudio"
  | "openai"
  | "anthropic"
  | "gemini"
  | "openrouter"
  | "custom";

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

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 1500
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timeout);
  }
}

export async function detectLlmProvider(
  options: DetectLlmOptions = {}
): Promise<DetectedLlmProvider | null> {
  const ollamaBase = (options.ollamaBaseUrl || process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const lmStudioBase = (options.lmStudioBaseUrl || "http://127.0.0.1:1234").replace(/\/+$/, "");

  const customEndpoint = process.env.VINISA_LLM_ENDPOINT?.trim();
  if (!options.localOnly && customEndpoint) {
    return {
      provider: "custom",
      endpoint: customEndpoint,
      model: options.model || process.env.VINISA_LLM_MODEL?.trim() || "default",
      apiKey: process.env.VINISA_LLM_API_KEY?.trim(),
    };
  }

  if (!options.localOnly) {
    if (process.env.ANTHROPIC_API_KEY?.trim()) {
      return {
        provider: "anthropic",
        endpoint: "https://api.anthropic.com/v1/messages",
        model: options.model || "claude-3-5-haiku-latest",
        apiKey: process.env.ANTHROPIC_API_KEY.trim(),
      };
    }
    if (process.env.OPENAI_API_KEY?.trim()) {
      return {
        provider: "openai",
        endpoint: "https://api.openai.com/v1/chat/completions",
        model: options.model || "gpt-4o-mini",
        apiKey: process.env.OPENAI_API_KEY.trim(),
      };
    }
    if (process.env.GEMINI_API_KEY?.trim()) {
      const model = options.model || "gemini-2.5-flash";
      return {
        provider: "gemini",
        endpoint: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        model,
        apiKey: process.env.GEMINI_API_KEY.trim(),
      };
    }
    if (process.env.OPENROUTER_API_KEY?.trim()) {
      return {
        provider: "openrouter",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        model: options.model || "anthropic/claude-3.5-haiku",
        apiKey: process.env.OPENROUTER_API_KEY.trim(),
      };
    }
  }

  // Probe local Ollama
  const ollamaTags = await fetchJsonWithTimeout(`${ollamaBase}/api/tags`, {}, 800);
  if (ollamaTags.ok && ollamaTags.data && typeof ollamaTags.data === "object") {
    const models = (ollamaTags.data as { models?: Array<{ name?: string }> }).models;
    const firstModel = Array.isArray(models) && models[0]?.name ? models[0].name : "llama3.2";
    return {
      provider: "ollama",
      endpoint: `${ollamaBase}/api/chat`,
      model: options.model || firstModel,
    };
  }

  // Probe local LM Studio
  const lmModels = await fetchJsonWithTimeout(`${lmStudioBase}/v1/models`, {}, 800);
  if (lmModels.ok && lmModels.data && typeof lmModels.data === "object") {
    const list = (lmModels.data as { data?: Array<{ id?: string }> }).data;
    const firstModel = Array.isArray(list) && list[0]?.id ? list[0].id : "local-model";
    return {
      provider: "lmstudio",
      endpoint: `${lmStudioBase}/v1/chat/completions`,
      model: options.model || firstModel,
    };
  }

  return null;
}

export async function completeLlmPrompt(
  target: DetectedLlmProvider,
  system: string,
  prompt: string,
  timeoutMs = 20000
): Promise<string> {
  if (target.provider === "ollama") {
    const res = await fetchJsonWithTimeout(
      target.endpoint,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: target.model,
          stream: false,
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
        }),
      },
      timeoutMs
    );
    if (!res.ok) {
      throw new Error(`Ollama request failed (HTTP ${res.status})`);
    }
    const content = (res.data as { message?: { content?: string } })?.message?.content;
    if (!content) throw new Error("Ollama returned empty response.");
    return content.trim();
  }

  if (target.provider === "anthropic") {
    const res = await fetchJsonWithTimeout(
      target.endpoint,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": target.apiKey ?? "",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: target.model,
          max_tokens: 512,
          system,
          messages: [{ role: "user", content: prompt }],
        }),
      },
      timeoutMs
    );
    if (!res.ok) {
      throw new Error(`Anthropic request failed (HTTP ${res.status})`);
    }
    const blocks = (res.data as { content?: Array<{ text?: string }> })?.content;
    const text = Array.isArray(blocks) ? blocks.map((b) => b.text ?? "").join("") : "";
    if (!text.trim()) throw new Error("Anthropic returned empty response.");
    return text.trim();
  }

  if (target.provider === "gemini") {
    const url = `${target.endpoint}?key=${encodeURIComponent(target.apiKey ?? "")}`;
    const res = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
        }),
      },
      timeoutMs
    );
    if (!res.ok) {
      throw new Error(`Gemini request failed (HTTP ${res.status})`);
    }
    const candidates = (res.data as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })?.candidates;
    const text = candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text.trim()) throw new Error("Gemini returned empty response.");
    return text.trim();
  }

  // OpenAI, LM Studio, OpenRouter, or custom OpenAI-compatible endpoint
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.apiKey) {
    headers.authorization = `Bearer ${target.apiKey}`;
  }
  const res = await fetchJsonWithTimeout(
    target.endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: target.model,
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
      }),
    },
    timeoutMs
  );
  if (!res.ok) {
    throw new Error(`LLM request (${target.provider}) failed (HTTP ${res.status})`);
  }
  const content = (res.data as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0]?.message?.content;
  if (!content) throw new Error(`LLM (${target.provider}) returned empty response.`);
  return content.trim();
}

export async function synthesizeSearchAnswer(
  query: string,
  hits: SearchHit[],
  provider: DetectedLlmProvider
): Promise<string> {
  if (hits.length === 0) {
    return `No Vinisa Q&A decisions matched "${query}".`;
  }

  const context = hits
    .map((h, i) => {
      const target = h.file
        ? `${h.file}${h.lines ? `:${h.lines}` : ""}${h.symbol ? `::${h.symbol}` : ""}`
        : h.symbol || h.files[0] || h.project;
      return [
        `[${i + 1}] project=${h.project} commit=${h.commitSha} target=${target}${h.url ? ` url=${h.url}` : ""}`,
        `Q: ${h.question}`,
        `A: ${h.answer}`,
      ].join("\n");
    })
    .join("\n\n");

  const system =
    "You are Vinisa Decision Recall. Answer the developer's question strictly using the retrieved human-authored Q&A records below. Be concise (2-4 sentences). Always cite the commit SHA and file/symbol. Never invent details not present in the records.";
  const prompt = `Question: ${query}\n\nRetrieved Records:\n${context}`;

  return completeLlmPrompt(provider, system, prompt);
}
