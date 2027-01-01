# Vinisa (විනිස) — Self-Hosted Centralized Receiver (Optional)

Teams that want a single searchable store for Vinisa sessions (without uploading raw source code or diffs) can deploy [worker.ts](./worker.ts) on Cloudflare Workers + D1 in under 2 minutes.

## Quick Setup

1. Create a D1 database and apply [schema.sql](./schema.sql):
   ```bash
   npx wrangler d1 create vinisa-receipts
   npx wrangler d1 execute vinisa-receipts --file=server/schema.sql
   ```
2. Add a `wrangler.toml` pointing at your D1 database:
   ```toml
   name = "vinisa-receiver"
   main = "server/worker.ts"
   compatibility_date = "2026-01-01"

   [[d1_databases]]
   binding = "DB"
   database_name = "vinisa-receipts"
   database_id = "<your-d1-database-id>"
   ```
3. Set an optional bearer token secret and deploy:
   ```bash
   npx wrangler secret put API_TOKEN
   npx wrangler deploy
   ```
4. Point repos at your receiver via `.vinisa.json` (and `VINISA_SYNC_TOKEN` in each developer's gitignored `.env`):
   ```json
   {
     "syncTargets": {
       "worker": {
         "type": "http",
         "endpoint": "https://vinisa.your-company.workers.dev/api/v1/sessions",
         "tokenEnv": "VINISA_SYNC_TOKEN"
       }
     }
   }
   ```
5. Verify connectivity without writing a session:
   ```bash
   npx vinisa-cli test-adapter .
   ```
6. `vinisa save` is **local-only by default**. Push pending sessions anytime with `vinisa sync .`, pass `--sync` on `save`, or install the optional `post-commit` hook.
