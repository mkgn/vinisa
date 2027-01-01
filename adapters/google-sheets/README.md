# Google Sheets Adapter (Low-Volume Setup)

Push Vinisa Q&A sessions into a single Google Sheet with **automatic per-project tabs** and a hardcoded API key check — zero OAuth setup and zero servers to host.

## 1. Create the Google Sheet & Apps Script

1. Create a new Google Sheet (e.g. `Vinisa Q&A Log`).
2. Open **Extensions -> Apps Script**.
3. Replace the default code with [Code.gs](./Code.gs).
4. Change `API_KEY` at the top of `Code.gs` to a strong random secret:
   ```javascript
   const API_KEY = "replace-with-a-strong-random-secret";
   ```
5. Click **Deploy -> New deployment**:
   - **Type:** `Web app`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone` *(access is gated by your `API_KEY` check in `doPost`)*
6. Copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).

## 2. Configure Vinisa (Keep the Key Out of Git)

In your repo's `.vinisa.json` (safe to commit — no secrets):
```json
{
  "project": "acme-web",
  "syncTargets": {
    "sheets": {
      "type": "http",
      "payloadFormat": "flat",
      "tabName": "acme-web",
      "timeoutMs": 8000
    }
  }
}
```

In each developer's gitignored `.env` file:
```env
VINISA_SYNC_URL=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec?apiKey=replace-with-a-strong-random-secret
```

*(Vinisa auto-loads `.env` and preserves `"payloadFormat": "flat"` and `"tabName"` from `.vinisa.json`.)*

## 3. How Multi-Tab Routing Works

- Each row's `tabName` (falling back to `project`) determines the tab name in the spreadsheet (e.g., `acme-web`, `payments-api`).
- If the tab does not exist yet, `Code.gs` creates it automatically with bold frozen headers:
  `timestamp | project | branch | commitSha | riskLevel | mode | file | lines | symbol | question | answer | skipped | needsReview | wordCount | diffHash | skillLevel`
- Uses `LockService` so concurrent pushes from teammates do not overwrite rows.

## 4. Test & Sync

First verify your URL and `API_KEY` without writing any rows:
```bash
npx vinisa-cli test-adapter .
```
When it prints `PASS: HTTP adapter connected and verified. Vinisa is ready for work.`, save locally and push:
```bash
npx vinisa-cli save . --last --qa-file answers.json
npx vinisa-cli sync .
```
*(Or pass `--sync` on `save`, or install the optional `post-commit` hook so saved receipts sync automatically after each commit.)*

If offline or the script returns an error, Vinisa keeps the session locally and retries on the next `vinisa sync .`.
