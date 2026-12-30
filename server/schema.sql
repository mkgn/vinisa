CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  repo_path TEXT,
  branch TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  diff_source TEXT NOT NULL,
  diff_range TEXT NOT NULL,
  diff_hash TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  skill_level TEXT,
  mode TEXT NOT NULL,
  model TEXT,
  files_json TEXT NOT NULL,
  qa_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_project_created
  ON sessions (project, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_diff_hash
  ON sessions (diff_hash);
