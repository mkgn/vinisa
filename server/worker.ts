/**
 * Minimal self-hostable Cloudflare Worker + D1 receiver for Vinisa.
 * Stores only session metadata and human Q&A — never raw source code or full diffs.
 *
 * Endpoints:
 *   POST /api/v1/sessions       — ingest a SessionEntry from the CLI
 *   GET  /api/v1/sessions       — list recent sessions (?project=<name>&limit=50)
 *   GET  /api/v1/policy         — return centralized org policy JSON
 *   GET  /health                — simple health check
 */

export interface Env {
  DB: D1Database;
  API_TOKEN?: string;
}

interface D1Database {
  prepare(query: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
      all(): Promise<{ results: unknown[] }>;
    };
  };
}

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });
}

function isAuthorized(req: Request, env: Env): boolean {
  if (!env.API_TOKEN) return true;
  const auth = req.headers.get("authorization") ?? "";
  return auth === `Bearer ${env.API_TOKEN}`;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    if (!isAuthorized(req, env)) {
      return unauthorized();
    }

    if (req.method === "POST" && url.pathname === "/api/v1/sessions") {
      const body = (await req.json()) as {
        ping?: boolean;
        vinisaTest?: boolean;
        project?: string;
        repoPath?: string;
        session?: {
          id?: string;
          branch?: string;
          commitSha?: string;
          diffSource?: string;
          diffRange?: string;
          diffHash?: string;
          riskLevel?: string;
          skillLevel?: string;
          mode?: string;
          model?: string;
          files?: string[];
          qa?: unknown[];
        };
      };

      if (body?.ping && body?.vinisaTest) {
        return Response.json({ ok: true, service: "vinisa-worker" });
      }

      const s = body?.session;
      if (!body?.project || !s?.id || !s?.diffHash || !Array.isArray(s?.qa)) {
        return Response.json({ error: "Invalid session payload" }, { status: 400 });
      }

      await env.DB.prepare(
        `INSERT OR REPLACE INTO sessions
          (id, project, repo_path, branch, commit_sha, diff_source, diff_range, diff_hash, risk_level, skill_level, mode, model, files_json, qa_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          s.id,
          body.project,
          body.repoPath ?? null,
          s.branch ?? "",
          s.commitSha ?? "",
          s.diffSource ?? "",
          s.diffRange ?? "",
          s.diffHash,
          s.riskLevel ?? "low",
          s.skillLevel ?? null,
          s.mode ?? "agent-skill",
          s.model ?? null,
          JSON.stringify(s.files ?? []),
          JSON.stringify(s.qa),
          s.id
        )
        .run();

      return Response.json({ stored: true, id: s.id, diffHash: s.diffHash }, { status: 201 });
    }

    if (req.method === "GET" && url.pathname === "/api/v1/sessions") {
      const project = url.searchParams.get("project");
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));

      const stmt = project
        ? env.DB.prepare(
            "SELECT * FROM sessions WHERE project = ? ORDER BY created_at DESC LIMIT ?"
          ).bind(project, limit)
        : env.DB.prepare("SELECT * FROM sessions ORDER BY created_at DESC LIMIT ?").bind(limit);

      const { results } = await stmt.all();
      return Response.json({ sessions: results });
    }

    if (req.method === "GET" && url.pathname === "/api/v1/policy") {
      return Response.json({
        questionMode: "adaptive",
        maxQuestions: 6,
        minChurnToTrigger: 15,
        skipAllowed: false,
        highRiskPaths: ["**/auth/**", "**/billing/**", "**/migrations/**"],
        lockedKeys: ["skipAllowed", "highRiskPaths"],
      });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
};
