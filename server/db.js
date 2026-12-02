import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
PRAGMA foreign_keys = ON;

-- People who own inbound: partners, investment team, platform/ops.
CREATE TABLE IF NOT EXISTS people (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  team        TEXT NOT NULL,              -- 'investments' | 'platform' | 'ops'
  sectors     TEXT NOT NULL DEFAULT '[]'  -- JSON array of sectors this person covers
);

-- Raw inbound exactly as received. Never edited after insert.
CREATE TABLE IF NOT EXISTS inbound (
  id           INTEGER PRIMARY KEY,
  received_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sender_name  TEXT,
  sender_email TEXT,
  subject      TEXT NOT NULL,
  body         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'new'
               CHECK (status IN ('new','reviewing','meeting','passed','archived')),
  assignee_id  INTEGER REFERENCES people(id)
);

-- Every triage attempt (rules or LLM) is its own row; the latest one is "current".
-- Keeping runs separate means we can re-triage, compare methods, and never lose the input.
CREATE TABLE IF NOT EXISTS triage_runs (
  id           INTEGER PRIMARY KEY,
  inbound_id   INTEGER NOT NULL REFERENCES inbound(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  method       TEXT NOT NULL CHECK (method IN ('rules','gemini')),
  category     TEXT NOT NULL
               CHECK (category IN ('pitch','vendor','partnership','event','other')),
  company      TEXT,
  sector       TEXT,
  stage        TEXT,
  ask_usd      REAL,
  geography    TEXT,
  traction     TEXT,
  summary      TEXT,
  thesis_score INTEGER CHECK (thesis_score BETWEEN 0 AND 100),
  reasons      TEXT NOT NULL DEFAULT '[]'  -- JSON array of {label, points}
);
CREATE INDEX IF NOT EXISTS idx_runs_inbound ON triage_runs(inbound_id, id DESC);

-- Append-only audit trail of who did what.
CREATE TABLE IF NOT EXISTS activity (
  id          INTEGER PRIMARY KEY,
  inbound_id  INTEGER NOT NULL REFERENCES inbound(id) ON DELETE CASCADE,
  at          TEXT NOT NULL DEFAULT (datetime('now')),
  action      TEXT NOT NULL,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS idx_activity_inbound ON activity(inbound_id, id);

-- Current view: each inbound joined to its most recent triage run.
CREATE VIEW IF NOT EXISTS inbound_current AS
SELECT i.*, p.name AS assignee_name, p.team AS assignee_team,
       t.id AS run_id, t.method, t.category, t.company, t.sector, t.stage, t.ask_usd,
       t.geography, t.traction, t.summary, t.thesis_score, t.reasons
FROM inbound i
LEFT JOIN people p ON p.id = i.assignee_id
LEFT JOIN triage_runs t ON t.id = (
  SELECT id FROM triage_runs WHERE inbound_id = i.id ORDER BY id DESC LIMIT 1
);
`;

export function openDb(path = process.env.DB_PATH || 'data/dealdesk.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}
