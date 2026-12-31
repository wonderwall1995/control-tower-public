// 기록 DB 스키마. 원본 설명: docs/design/records-db.md 7절
// 바꾸면 SCHEMA_VERSION을 올리고 문서 12절에 기록한다.

export const SCHEMA_VERSION = 2;

export const SCHEMA_V1 = `
CREATE TABLE targets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES targets(id),
  base TEXT NOT NULL,
  head TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('merge','push','manual')),
  pr_number INTEGER,
  title TEXT,
  engine_version TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  report_sha256 TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE cases (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES targets(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  operation_id TEXT NOT NULL,
  form TEXT NOT NULL CHECK (form IN ('blackbox','whitebox')),
  file_path TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  generator_version TEXT NOT NULL,
  model TEXT,
  prompt_version TEXT,
  status TEXT NOT NULL CHECK (status IN ('generated','passed','pending-review','pinned','bug','retired','superseded')),
  superseded_by TEXT REFERENCES cases(id),
  created_at TEXT NOT NULL,
  UNIQUE (target_id, file_path)
);

CREATE TABLE status_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('factory','user')),
  reason TEXT,
  run_id TEXT REFERENCES runs(id),
  at TEXT NOT NULL
);

CREATE TABLE executions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  result TEXT NOT NULL CHECK (result IN ('pass','fail','error')),
  detail TEXT,
  at TEXT NOT NULL
);

CREATE TABLE proposals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('retire','supersede')),
  replacement_case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','accepted','rejected')),
  decision_reason TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE tombstones (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  last_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  deleted_at TEXT NOT NULL
);

CREATE INDEX cases_target_status ON cases(target_id, status);
CREATE INDEX cases_operation ON cases(operation_id);
CREATE INDEX cases_run ON cases(run_id);
CREATE INDEX executions_run ON executions(run_id);
CREATE INDEX status_events_case ON status_events(case_id);
`;

/** v1 → v2: 실행 관측(REQ-0004). 표만 더하므로 v1 자료는 그대로다. */
export const MIGRATION_V2 = `
CREATE TABLE observations (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES targets(id),
  rev TEXT,
  map_sha256 TEXT NOT NULL,
  observer TEXT NOT NULL,
  operations INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (target_id, map_sha256)
);

CREATE TABLE run_observations (
  run_id TEXT NOT NULL REFERENCES runs(id),
  observation_id TEXT NOT NULL REFERENCES observations(id),
  PRIMARY KEY (run_id, observation_id)
);

CREATE INDEX run_observations_observation ON run_observations(observation_id);
`;

/** 버전 n에서 n+1로 가는 단계. 0 → 1은 SCHEMA_V1이다. */
export const MIGRATIONS: readonly string[] = [SCHEMA_V1, MIGRATION_V2];
