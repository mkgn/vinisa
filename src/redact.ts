export interface RedactionResult {
  text: string;
  count: number;
}

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { label: "OPENAI_KEY", regex: /\bsk-[a-zA-Z0-9_-]{20,}\b/g },
  { label: "ANTHROPIC_KEY", regex: /\bsk-ant-[a-zA-Z0-9_-]{20,}\b/g },
  { label: "GITHUB_TOKEN", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{20,}\b/g },
  { label: "AWS_ACCESS_KEY", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: "SLACK_TOKEN", regex: /\bxox[baprs]-[a-zA-Z0-9-]{10,}\b/g },
  {
    label: "BEARER_TOKEN",
    regex: /(Authorization\s*:\s*Bearer\s+)[a-zA-Z0-9._~+/-]+=*/gi,
  },
  {
    label: "CONNECTION_STRING",
    regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s]+:[^@\s]+@[^\s"']+/gi,
  },
  {
    label: "EMAIL",
    regex: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
  },
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function redactSecrets(input: string, extraTerms: string[] = []): RedactionResult {
  let text = input;
  let count = 0;

  for (const { label, regex } of SECRET_PATTERNS) {
    text = text.replace(regex, (match, prefix?: string) => {
      count += 1;
      if (label === "BEARER_TOKEN" && typeof prefix === "string") {
        return `${prefix}[REDACTED:${label}]`;
      }
      return `[REDACTED:${label}]`;
    });
  }

  for (const rawTerm of extraTerms) {
    const term = rawTerm.trim();
    if (!term) continue;
    const re = new RegExp(escapeRegex(term), "gi");
    text = text.replace(re, () => {
      count += 1;
      return "[REDACTED:CUSTOM_TERM]";
    });
  }

  return { text, count };
}
