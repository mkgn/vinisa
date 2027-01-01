# Changelog

All notable changes to `vinisa-cli` are documented in this file.

## Unreleased (`v0.5.x` Pilot Polish)
- Added `vinisa upgrade` command to migrate `.vinisa.json` to `"schemaVersion": 1`, migrate legacy `"sync"` -> `"syncTargets.default"`, refresh IDE skill files, and update installed Git hooks in place (preserving `--mode warn|require`).
- Added additive-only deprecation fallback for legacy top-level `"sync"` in `.vinisa.json` (auto-mapped to `"syncTargets.default"` with warning).
- Aligned default local log storage path with `repoPath` when `--out` is omitted (`G2`).
- Renamed `"needs-architecture-knowledge"` gap tag to neutral `"architecture-boundaries"` (`M2`).
- Added untracked-files hint in `vinisa scan` when no tracked diff exists yet.
- Added cross-OS GitHub Actions CI matrix (`.github/workflows/ci.yml`).

## `0.5.0-beta.1` — 2027-01-01
- Initial public npm release as **`vinisa-cli`** (CLI binary command: `vinisa`).
- Zero-key, zero-runtime-dependency CLI & Agent Skill for Cursor, Claude Code, GitHub Copilot, Antigravity, and Codex.
- Commands: `init`, `update-skills`, `scan`, `save`, `sync`, `check`, `ci-check`, `pr`, `show`, `search`, `report`, `digest`, `analyze`, `hook`, `test-adapter`, `doctor`, `help`.
- Local-only `save` by default, strict CLI flags (exit `2`), non-blocking `warn` hooks with `VINISA_SKIP_HOOK=1` / `VINISA_SKIP_SYNC=1`, Visual Studio MinGit `npx.cmd` probe, keyed `syncTargets` with Google Sheets Apps Script multi-tab adapter, and LF line endings.
