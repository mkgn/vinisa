import fs from "node:fs";
import path from "node:path";
export const STACK_PACKS_DIR = path.join(".vinisa", "stacks");
export const BUILTIN_STACKS = [
    {
        id: "dotnet-razor",
        title: ".NET / Blazor / Razor",
        repoMarkers: [/\.csproj$/i, /\.sln$/i, /\.razor$/i],
        filePatterns: [/\.(cs|razor|cshtml)$/i],
        noisePatterns: [/\.designer\.cs$/i, /\.g\.cs$/i, /\.g\.i\.cs$/i, /modelsnapshot\.cs$/i],
        layerRules: [
            { layer: "ui", pattern: /\.(razor|cshtml|css|scss)$/i },
            { layer: "data", pattern: /(^|\/)(migrations|data|db|repositories)(\/|$)|dbcontext/i },
            { layer: "config", pattern: /(^|\/)(program|startup)\.cs$|appsettings.*\.json$|\.csproj$/i },
            { layer: "service", pattern: /(services?|controllers?|endpoints?|handlers?)/i },
        ],
        markdown: `# Vinisa Stack Pack: dotnet-razor (.NET / Blazor / Razor)

## Layer Map
- **UI:** \`*.razor\`, \`*.cshtml\`, component code-behind (\`*.razor.cs\`)
- **Service / API:** \`Services/*.cs\`, \`Controllers/*.cs\`, \`Endpoints/*.cs\`
- **Data / EF Core:** \`Data/*.cs\`, \`Migrations/*.cs\`, \`*DbContext.cs\`
- **Config / DI:** \`Program.cs\`, \`Startup.cs\`, \`appsettings*.json\`, \`*.csproj\`

## High-Value Failure Modes (What to Probe)
- **Blazor lifecycle & rendering:** Misplaced async loads in \`OnParametersSetAsync\` vs \`OnInitializedAsync\`, redundant \`StateHasChanged()\` loops, memory leaks from unsubscribed events missing \`IDisposable\`.
- **DI lifetimes & concurrency:** \`Scoped\` services (especially \`DbContext\`) injected into \`Singleton\`, concurrent EF Core operations sharing one \`DbContext\` instead of \`IDbContextFactory\`.
- **Async correctness:** \`async void\` handlers outside UI events, missing \`CancellationToken\`, blocking calls (\`.Result\` / \`.Wait()\`).
- **EF Core & security:** N+1 queries, missing \`AsNoTracking()\` on hot reads, missing auth attributes (\`[Authorize]\`), raw HTML injection via \`@((MarkupString)...)\`.

## Noise & Discount Rules (Do Not Probe)
- \`*.Designer.cs\`, \`*.g.cs\`, \`*.g.i.cs\`, EF Core \`*ModelSnapshot.cs\`, trivial DTOs/records, formatting-only edits.

## Skill-Level Lens
- **intern:** DI basics, \`@bind\` data flow, and why \`async/await\` is used here.
- **junior:** Null guards, exception paths, and component parameter updates.
- **mid:** State boundaries, service contracts, and EF Core tracking/transaction scope.
- **senior:** Circuit memory retention, \`DbContext\` pooling/concurrency, and auth boundaries.
`,
    },
    {
        id: "react-next",
        title: "React / Next.js",
        repoMarkers: [/next\.config\.(js|mjs|ts)$/i, /(^|\/)package\.json$/i],
        filePatterns: [/\.(tsx|jsx)$/i, /(^|\/)(app|pages|components|hooks)\/.*\.(ts|js|tsx|jsx)$/i],
        noisePatterns: [/\.stories\.(tsx|jsx)$/i, /\.d\.ts$/i],
        layerRules: [
            { layer: "ui", pattern: /\.(tsx|jsx|css|scss)$/i },
            { layer: "api", pattern: /(^|\/)(api|actions|routes)(\/|$)|route\.(ts|js)$/i },
            { layer: "state", pattern: /(hooks?|store|context|providers?)/i },
        ],
        markdown: `# Vinisa Stack Pack: react-next (React / Next.js)

## Layer Map
- **UI Components:** \`components/*\`, \`*.tsx\`, \`*.jsx\`
- **Routes / Actions:** \`app/**/page.tsx\`, \`app/api/**/route.ts\`, Server Actions
- **State / Hooks:** \`hooks/*\`, \`store/*\`, Context providers

## High-Value Failure Modes (What to Probe)
- **Server vs Client boundaries:** Sensitive secrets or DB calls leaking into \`"use client"\` bundles; hydration mismatches from \`Date.now()\` / \`window\`.
- **Effect & render traps:** Missing or unstable \`useEffect\` dependencies, stale closures, infinite re-renders, uncancelled fetches.
- **Caching & mutations:** Stale Next.js cache after mutations (missing \`revalidatePath\` / tag invalidation), missing optimistic-update rollback.
- **Security & a11y:** \`dangerouslySetInnerHTML\` XSS, unvalidated Server Action inputs, missing auth checks on route handlers.

## Noise & Discount Rules (Do Not Probe)
- Generated \`*.d.ts\`, Storybook files, snapshot files, pure CSS token tweaks.

## Skill-Level Lens
- **intern:** Props vs state, component composition, and conditional rendering.
- **junior:** Loading/error states, form handling, and \`useEffect\` dependencies.
- **mid:** Server/Client boundary, cache invalidation, and state ownership.
- **senior:** Render performance, streaming/waterfall latency, and auth/CSRF boundaries.
`,
    },
    {
        id: "node-api",
        title: "Node / Bun / TypeScript API",
        repoMarkers: [/(^|\/)(package\.json|bun\.lockb?|tsconfig\.json)$/i],
        filePatterns: [/(^|\/)(src|server|api|routes|controllers|services|middleware)\/.*\.(ts|js|mjs|cjs)$/i],
        noisePatterns: [/\.d\.ts$/i, /\.min\.js$/i, /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i],
        layerRules: [
            { layer: "routes", pattern: /(routes?|controllers?|handlers?)/i },
            { layer: "middleware", pattern: /(middleware|auth|guards?)/i },
            { layer: "service", pattern: /(services?|lib|core)/i },
            { layer: "data", pattern: /(db|models?|repositories?|migrations?|schema)/i },
        ],
        markdown: `# Vinisa Stack Pack: node-api (Node / Bun / TypeScript API)

## Layer Map
- **Routes / Controllers:** HTTP handlers, validators, response serialization
- **Middleware:** Auth, CSRF, rate limiting, error boundaries
- **Services:** Business logic, idempotency, retries, outbound HTTP
- **Data:** ORM/SQL queries, transactions, schema migrations

## High-Value Failure Modes (What to Probe)
- **Input validation & injection:** Unvalidated request bodies/query params, SQL/command/path traversal injection, prototype pollution.
- **Auth & secrets:** Missing authz checks on object IDs (IDOR), plaintext token storage, leaking tokens/stack traces in logs or responses.
- **Async & timeouts:** Unbounded \`Promise.all\`, missing timeouts/abort signals on outbound \`fetch\`, unhandled promise rejections.
- **Transactions & idempotency:** Partial writes without DB transactions, duplicate webhook/retry processing.

## Noise & Discount Rules (Do Not Probe)
- Build output (\`dist/*\`), lockfiles, type-only re-exports, formatting-only changes.

## Skill-Level Lens
- **intern:** Route -> service -> DB request flow and status codes.
- **junior:** Input validation, null checks, and error handling paths.
- **mid:** Transaction boundaries, idempotency keys, and API contracts.
- **senior:** Concurrency races, backpressure, timeouts, and security posture.
`,
    },
    {
        id: "sql-migrations",
        title: "SQL & Database Migrations",
        repoMarkers: [/migrations/i, /\.sql$/i, /schema\.prisma$/i],
        filePatterns: [/\.(sql|prisma)$/i, /(^|\/)migrations\//i],
        noisePatterns: [/modelsnapshot\.cs$/i, /migration\.lock$/i],
        layerRules: [{ layer: "data", pattern: /.*/ }],
        markdown: `# Vinisa Stack Pack: sql-migrations (SQL & Database Migrations)

## Layer Map
- **Schema DDL:** Table/column/index creation and alteration scripts
- **Backfills / Data Migrations:** One-off updates, seeds, constraint additions

## High-Value Failure Modes (What to Probe)
- **Zero-downtime safety:** Destructive \`DROP COLUMN\` / renames before app rollout, table-locking \`ALTER TABLE\` or non-concurrent index builds on large tables.
- **Constraints & defaults:** Adding \`NOT NULL\` without default/backfill, missing unique indexes behind idempotency checks, missing foreign-key indexes.
- **Query correctness:** Missing \`WHERE\` clauses, accidental Cartesian joins, N+1 or full table scans on hot paths.
- **Rollback plan:** Irreversible data loss if deploy rolls back mid-rollout.

## Noise & Discount Rules (Do Not Probe)
- Auto-generated EF \`*ModelSnapshot.cs\`, checksum/lock metadata.

## Skill-Level Lens
- **intern:** Foreign keys, primary keys, and why migrations run in order.
- **junior:** Nullability, default values, and basic index purpose.
- **mid:** Lock impact, transaction safety, and rollback compatibility.
- **senior:** Expand-and-contract rollout, backfill throttling, and query plan impact.
`,
    },
];
export const STACK_BY_ID = new Map(BUILTIN_STACKS.map((s) => [s.id, s]));
export function getStackPack(id) {
    return STACK_BY_ID.get(id.trim().toLowerCase());
}
export function detectRepoStacks(repoPath) {
    const found = new Set();
    const sampleFiles = [];
    function walk(dir, depth) {
        if (depth > 3 || sampleFiles.length >= 400)
            return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "bin" || entry.name === "obj" || entry.name === "dist") {
                continue;
            }
            const full = path.join(dir, entry.name);
            const rel = path.relative(repoPath, full).replace(/\\/g, "/");
            if (entry.isDirectory()) {
                if (/migrations/i.test(entry.name))
                    sampleFiles.push(`${rel}/`);
                walk(full, depth + 1);
            }
            else {
                sampleFiles.push(rel);
            }
        }
    }
    walk(repoPath, 0);
    for (const stack of BUILTIN_STACKS) {
        if (stack.id === "react-next") {
            const hasTsx = sampleFiles.some((f) => /\.(tsx|jsx)$/i.test(f));
            const hasNext = sampleFiles.some((f) => /next\.config\.(js|mjs|ts)$/i.test(f));
            if (hasTsx || hasNext)
                found.add(stack.id);
            continue;
        }
        if (stack.id === "node-api") {
            const hasPkg = sampleFiles.some((f) => /(^|\/)package\.json$/i.test(f));
            const hasApiFile = sampleFiles.some((f) => stack.filePatterns.some((re) => re.test(f)));
            if (hasPkg && hasApiFile)
                found.add(stack.id);
            continue;
        }
        if (stack.repoMarkers.some((re) => sampleFiles.some((f) => re.test(f)))) {
            found.add(stack.id);
        }
    }
    return Array.from(found);
}
export function matchDiffStacks(repoPath, activeFiles, configuredStacks, remoteSkills) {
    const remoteById = new Map((remoteSkills ?? []).map((s) => [s.id.toLowerCase(), s]));
    const useAuto = !configuredStacks || configuredStacks.length === 0 || configuredStacks.includes("auto");
    const candidateIds = useAuto
        ? BUILTIN_STACKS.map((s) => s.id)
        : configuredStacks.map((s) => s.trim().toLowerCase()).filter(Boolean);
    const refs = [];
    for (const id of candidateIds) {
        const def = getStackPack(id);
        const remote = remoteById.get(id);
        if (!def && !remote)
            continue;
        const matchedFiles = def
            ? activeFiles
                .filter((f) => !def.noisePatterns.some((n) => n.test(f.path)))
                .filter((f) => def.filePatterns.some((re) => re.test(f.path)))
                .map((f) => f.path)
            : activeFiles.map((f) => f.path);
        if (matchedFiles.length === 0)
            continue;
        if (remote) {
            refs.push({
                id: remote.id,
                path: remote.path,
                source: "remote",
                matchedFiles,
            });
            continue;
        }
        const localPackPath = path.join(repoPath, STACK_PACKS_DIR, `${id}.md`);
        refs.push({
            id,
            path: fs.existsSync(localPackPath) ? localPackPath : path.join(STACK_PACKS_DIR, `${id}.md`),
            source: "local",
            matchedFiles,
        });
    }
    return refs;
}
export function installStackPacks(repoPath, stackIds, overwrite = false) {
    const outcomes = [];
    const targetDir = path.join(repoPath, STACK_PACKS_DIR);
    for (const rawId of stackIds) {
        const def = getStackPack(rawId);
        if (!def)
            continue;
        fs.mkdirSync(targetDir, { recursive: true });
        const relFile = `${STACK_PACKS_DIR.replace(/\\/g, "/")}/${def.id}.md`;
        const fullPath = path.join(targetDir, `${def.id}.md`);
        const exists = fs.existsSync(fullPath);
        if (exists && !overwrite) {
            outcomes.push({ file: relFile, status: "kept" });
            continue;
        }
        fs.writeFileSync(fullPath, def.markdown, "utf8");
        outcomes.push({ file: relFile, status: exists ? "updated" : "created" });
    }
    return outcomes;
}
export function injectInlineStackBlocks(skillMarkdown, stackIds) {
    let output = skillMarkdown;
    for (const rawId of stackIds) {
        const def = getStackPack(rawId);
        if (!def)
            continue;
        const start = `<!-- >>> vinisa:stack:${def.id} >>> -->`;
        const end = `<!-- <<< vinisa:stack:${def.id} <<< -->`;
        const block = `${start}\n${def.markdown.trim()}\n${end}`;
        const re = new RegExp(`${start}[\\s\\S]*?${end}\\r?\\n?`, "m");
        if (re.test(output)) {
            output = output.replace(re, `${block}\n`);
        }
        else {
            const sep = output.endsWith("\n") ? "\n" : "\n\n";
            output = `${output}${sep}${block}\n`;
        }
    }
    return output;
}
