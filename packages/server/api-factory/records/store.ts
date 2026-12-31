// 로컬 기록 DB. 원본 설명: docs/design/records-db.md
// node:sqlite는 이 패키지 안에서만 쓴다. 밖으로는 RecordStore만 내보낸다.

import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import { autoClassify, canTransition, isTerminal, type Actor, type CaseStatus, type ExecutionResult } from "./status.ts";

export const MAX_TEXT = 4000;

export class RecordError extends Error {
  override name = "RecordError";
}

export interface StoreOptions {
  /** UTC ISO-8601 시각을 돌려준다. 테스트에서 고정 시계를 넣는다. */
  clock?: () => string;
  newId?: () => string;
}

export interface Target { id: string; name: string; createdAt: string }

export interface RunInput {
  targetId: string;
  base: string;
  head: string;
  trigger: { kind: "merge" | "push" | "manual"; prNumber?: number; title?: string };
  engineVersion: string;
  contractVersion: string;
  reportSha256?: string;
  /** 이 실행의 영향 분석에 쓴 관측(recordObservation의 id). 같은 대상이어야 한다. */
  observationIds?: string[];
}

export interface ObservationInput {
  targetId: string;
  /** 관측한 대상 커밋. 모르면 비운다. */
  rev?: string;
  /** 관측 지도(정규화 JSON)의 sha256. 지도 본문은 DB에 넣지 않는다. */
  mapSha256: string;
  observer: string;
  operations: number;
  requests: number;
}

export interface Observation extends ObservationInput {
  id: string;
  recordedAt: string;
}

export interface Run {
  id: string;
  targetId: string;
  base: string;
  head: string;
  trigger: RunInput["trigger"];
  engineVersion: string;
  contractVersion: string;
  reportSha256?: string;
  startedAt: string;
  finishedAt?: string;
  observationIds: string[];
}

export interface CaseInput {
  targetId: string;
  runId: string;
  operationId: string;
  form: "blackbox" | "whitebox";
  filePath: string;
  fileSha256: string;
  generatorVersion: string;
  model?: string;
  promptVersion?: string;
}

export interface CaseRecord extends CaseInput {
  id: string;
  status: CaseStatus;
  supersededBy?: string;
  createdAt: string;
}

export interface StatusEvent {
  seq: number;
  caseId: string;
  from?: CaseStatus;
  to: CaseStatus;
  actor: Actor;
  reason?: string;
  runId?: string;
  at: string;
}

export interface Execution {
  seq: number;
  runId: string;
  caseId: string;
  result: ExecutionResult;
  detail?: string;
  at: string;
}

export interface Proposal {
  seq: number;
  caseId: string;
  kind: "retire" | "supersede";
  replacementCaseId?: string;
  reason: string;
  state: "open" | "accepted" | "rejected";
  decisionReason?: string;
  createdAt: string;
  decidedAt?: string;
}

export interface Tombstone {
  seq: number;
  caseId: string;
  targetId: string;
  operationId: string;
  filePath: string;
  fileSha256: string;
  lastStatus: CaseStatus;
  reason: string;
  deletedAt: string;
}

export interface RunSummary {
  run: Run;
  generated: CaseRecord[];
  executions: Execution[];
  pendingReview: number;
}

export interface TransitionOptions {
  actor: Actor;
  reason?: string;
  runId?: string;
  replacementCaseId?: string;
}

type Row = Record<string, SQLInputValue>;

const opt = <T>(v: unknown): T | undefined => (v === null || v === undefined ? undefined : (v as T));

/** undefined 값의 키를 지워 선택 속성으로 만든다(exactOptionalPropertyTypes). */
function compact<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  const out = { ...o } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out as T;
}

function text(value: string | undefined, field: string, required: boolean): string | null {
  if (value === undefined || value === "") {
    if (required) throw new RecordError(`${field}가 비어 있다`);
    return null;
  }
  if (required && value.trim() === "") throw new RecordError(`${field}가 비어 있다`);
  if (value.length > MAX_TEXT) throw new RecordError(`${field}가 ${MAX_TEXT}자를 넘는다`);
  return value;
}

function relPath(p: string): string {
  const norm = p.replaceAll("\\", "/");
  if (norm === "" || norm.startsWith("/") || /^[A-Za-z]:/.test(norm) || norm.split("/").includes("..")) {
    throw new RecordError(`산출 경로는 산출 저장소 안의 상대 경로여야 한다: ${p}`);
  }
  return norm;
}

function sha256(v: string, field: string): string {
  if (!/^[0-9a-f]{64}$/.test(v)) throw new RecordError(`${field}는 소문자 sha256 16진수여야 한다`);
  return v;
}

export class RecordStore {
  readonly #db: DatabaseSync;
  readonly #clock: () => string;
  readonly #newId: () => string;

  private constructor(db: DatabaseSync, options: StoreOptions) {
    this.#db = db;
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#newId = options.newId ?? randomUUID;
  }

  /** path에 ":memory:"를 주면 메모리 DB를 연다. */
  static open(path: string, options: StoreOptions = {}): RecordStore {
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    try {
      const version = Number((db.prepare("PRAGMA user_version").get() as Row)["user_version"]);
      if (version > SCHEMA_VERSION) {
        throw new RecordError(`DB 스키마 버전 ${version}은 이 코드(${SCHEMA_VERSION})보다 새롭다`);
      }
      if (path !== ":memory:") db.exec("PRAGMA journal_mode=WAL");
      if (version < SCHEMA_VERSION) {
        // 0이면 새로 만들고, 낮은 버전이면 남은 단계만 적용한다. 한 트랜잭션이라 중간에 실패하면 원래 버전으로 남는다.
        db.exec("BEGIN");
        try {
          for (const step of MIGRATIONS.slice(version, SCHEMA_VERSION)) db.exec(step);
          db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      }
    } catch (e) {
      db.close();
      throw e;
    }
    return new RecordStore(db, options);
  }

  close(): void {
    this.#db.close();
  }

  get schemaVersion(): number {
    return Number((this.#db.prepare("PRAGMA user_version").get() as Row)["user_version"]);
  }

  #tx<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  #one(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.#db.prepare(sql).get(...params) as Row | undefined;
  }

  #all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.#db.prepare(sql).all(...params) as Row[];
  }

  #run(sql: string, ...params: SQLInputValue[]) {
    return this.#db.prepare(sql).run(...params);
  }

  // ── 쓰기 ──────────────────────────────────────────────

  ensureTarget(t: { id: string; name: string }): Target {
    const id = text(t.id, "대상 id", true)!;
    const name = text(t.name, "대상 이름", true)!;
    this.#run("INSERT INTO targets(id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING", id, name, this.#clock());
    const row = this.#one("SELECT * FROM targets WHERE id = ?", id)!;
    if (row["name"] !== name) throw new RecordError(`대상 ${id}의 이름이 기존 기록(${String(row["name"])})과 다르다`);
    return { id, name, createdAt: String(row["created_at"]) };
  }

  /** 관측 지도 하나를 등록한다. 같은 대상·같은 지도 해시가 이미 있으면 그 id를 돌려준다. */
  recordObservation(o: ObservationInput): string {
    const mapSha = sha256(o.mapSha256, "지도 해시");
    const rev = text(o.rev, "관측 리비전", false);
    const observer = text(o.observer, "관측기", true)!;
    for (const [k, v] of [["연산 수", o.operations], ["요청 수", o.requests]] as const) {
      if (!Number.isInteger(v) || v < 0) throw new RecordError(`${k}는 0 이상의 정수여야 한다`);
    }
    return this.#tx(() => {
      if (!this.#one("SELECT id FROM targets WHERE id = ?", o.targetId)) throw new RecordError(`대상이 없다: ${o.targetId}`);
      const prev = this.#one("SELECT * FROM observations WHERE target_id = ? AND map_sha256 = ?", o.targetId, mapSha);
      if (prev) {
        const prevRev = opt<string>(prev["rev"]);
        if (rev !== null && prevRev !== undefined && prevRev !== rev) {
          throw new RecordError(`같은 지도가 다른 리비전(${prevRev})으로 이미 등록돼 있다`);
        }
        if (rev !== null && prevRev === undefined) this.#run("UPDATE observations SET rev = ? WHERE id = ?", rev, String(prev["id"]));
        return String(prev["id"]);
      }
      const id = this.#newId();
      this.#run(
        `INSERT INTO observations(id, target_id, rev, map_sha256, observer, operations, requests, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        o.targetId,
        rev,
        mapSha,
        observer,
        o.operations,
        o.requests,
        this.#clock(),
      );
      return id;
    });
  }

  startRun(r: RunInput): string {
    const id = this.#newId();
    if (r.reportSha256 !== undefined) sha256(r.reportSha256, "보고서 해시");
    const obsIds = [...new Set(r.observationIds ?? [])];
    return this.#tx(() => {
      for (const o of obsIds) {
        const row = this.#one("SELECT target_id FROM observations WHERE id = ?", o);
        if (!row) throw new RecordError(`관측이 없다: ${o}`);
        if (row["target_id"] !== r.targetId) throw new RecordError("실행의 대상과 관측의 대상이 다르다");
      }
      this.#insertRun(id, r);
      for (const o of obsIds) this.#run("INSERT INTO run_observations(run_id, observation_id) VALUES (?, ?)", id, o);
      return id;
    });
  }

  #insertRun(id: string, r: RunInput): void {
    this.#run(
      `INSERT INTO runs(id, target_id, base, head, trigger_kind, pr_number, title, engine_version, contract_version, report_sha256, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      r.targetId,
      text(r.base, "base", true),
      text(r.head, "head", true),
      r.trigger.kind,
      r.trigger.prNumber ?? null,
      text(r.trigger.title, "제목", false),
      text(r.engineVersion, "엔진 버전", true),
      text(r.contractVersion, "계약 버전", true),
      r.reportSha256 ?? null,
      this.#clock(),
    );
  }

  finishRun(runId: string): void {
    const res = this.#run("UPDATE runs SET finished_at = ? WHERE id = ? AND finished_at IS NULL", this.#clock(), runId);
    if (res.changes === 0) throw new RecordError(`끝낼 수 있는 실행이 없다: ${runId}`);
  }

  recordCase(c: CaseInput): string {
    const id = this.#newId();
    const at = this.#clock();
    return this.#tx(() => {
      const run = this.#one("SELECT target_id FROM runs WHERE id = ?", c.runId);
      if (!run) throw new RecordError(`실행이 없다: ${c.runId}`);
      if (run["target_id"] !== c.targetId) throw new RecordError("케이스의 대상과 실행의 대상이 다르다");
      this.#run(
        `INSERT INTO cases(id, target_id, run_id, operation_id, form, file_path, file_sha256, generator_version, model, prompt_version, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'generated', ?)`,
        id,
        c.targetId,
        c.runId,
        text(c.operationId, "연산 id", true),
        c.form,
        relPath(c.filePath),
        sha256(c.fileSha256, "파일 해시"),
        text(c.generatorVersion, "생성기 버전", true),
        text(c.model, "모델", false),
        text(c.promptVersion, "프롬프트 버전", false),
        at,
      );
      this.#event(id, undefined, "generated", "factory", undefined, c.runId, at);
      return id;
    });
  }

  /** 실행 결과를 기록하고, 해당하면 공장 자동 분류를 적용한다. 바뀐 상태를 돌려준다. */
  recordExecution(e: { runId: string; caseId: string; result: ExecutionResult; detail?: string }): CaseStatus {
    const at = this.#clock();
    return this.#tx(() => {
      const c = this.#caseRow(e.caseId);
      const run = this.#one("SELECT target_id FROM runs WHERE id = ?", e.runId);
      if (!run) throw new RecordError(`실행이 없다: ${e.runId}`);
      if (run["target_id"] !== c["target_id"]) throw new RecordError("실행의 대상과 케이스의 대상이 다르다");
      this.#run(
        "INSERT INTO executions(run_id, case_id, result, detail, at) VALUES (?, ?, ?, ?, ?)",
        e.runId,
        e.caseId,
        e.result,
        text(e.detail, "실행 상세", false),
        at,
      );
      const from = c["status"] as CaseStatus;
      const to = autoClassify(from, e.result);
      if (!to) return from;
      this.#setStatus(e.caseId, from, to, "factory", undefined, e.runId, at);
      return to;
    });
  }

  transition(caseId: string, to: CaseStatus, o: TransitionOptions): void {
    const at = this.#clock();
    this.#tx(() => {
      const c = this.#caseRow(caseId);
      const from = c["status"] as CaseStatus;
      if (!canTransition(o.actor, from, to)) {
        throw new RecordError(`${o.actor}는 ${from} → ${to} 전이를 할 수 없다`);
      }
      const reason = text(o.reason, "사유", o.actor === "user");
      let replacement: string | null = null;
      if (to === "superseded") {
        replacement = o.replacementCaseId ?? null;
        if (!replacement) throw new RecordError("대체됨에는 대체하는 케이스가 필요하다");
        if (replacement === caseId) throw new RecordError("자기 자신으로 대체할 수 없다");
        const r = this.#caseRow(replacement);
        if (r["target_id"] !== c["target_id"]) throw new RecordError("대체 케이스는 같은 대상이어야 한다");
      } else if (o.replacementCaseId !== undefined) {
        throw new RecordError("대체 케이스는 대체됨 전이에만 쓴다");
      }
      this.#setStatus(caseId, from, to, o.actor, reason, o.runId ?? null, at, replacement);
      if (to === "retired") {
        this.#run(
          "UPDATE proposals SET state = 'accepted', decision_reason = ?, decided_at = ? WHERE case_id = ? AND kind = 'retire' AND state = 'open'",
          reason,
          at,
          caseId,
        );
      }
      if (to === "superseded") {
        // 고른 대체 케이스의 제안만 수락한다. 다른 대체 케이스를 가리키던 열린 제안은 이 선택으로 닫는다.
        this.#run(
          "UPDATE proposals SET state = 'accepted', decision_reason = ?, decided_at = ? WHERE case_id = ? AND kind = 'supersede' AND state = 'open' AND replacement_case_id = ?",
          reason,
          at,
          caseId,
          replacement,
        );
        this.#run(
          "UPDATE proposals SET state = 'rejected', decision_reason = ?, decided_at = ? WHERE case_id = ? AND kind = 'supersede' AND state = 'open'",
          `다른 대체 케이스(${String(replacement)})로 대체했다`,
          at,
          caseId,
        );
      }
      if (isTerminal(to)) {
        // 끝난 케이스에 남은 사용 중지 제안도 닫는다
        this.#run(
          "UPDATE proposals SET state = 'rejected', decision_reason = ?, decided_at = ? WHERE case_id = ? AND state = 'open'",
          `케이스가 ${to}가 됐다`,
          at,
          caseId,
        );
      }
    });
  }

  /** 공장의 사용 중지·대체 제안. 상태는 바꾸지 않는다. */
  propose(p: { caseId: string; kind: "retire" | "supersede"; reason: string; replacementCaseId?: string }): number {
    const at = this.#clock();
    return this.#tx(() => {
      const c = this.#caseRow(p.caseId);
      if (c["status"] === "retired" || c["status"] === "superseded") {
        throw new RecordError(`이미 ${String(c["status"])}인 케이스에는 제안할 수 없다`);
      }
      if (p.kind === "supersede") {
        if (!p.replacementCaseId) throw new RecordError("대체 제안에는 대체 케이스가 필요하다");
        if (p.replacementCaseId === p.caseId) throw new RecordError("자기 자신으로 대체할 수 없다");
        const r = this.#caseRow(p.replacementCaseId);
        if (r["target_id"] !== c["target_id"]) throw new RecordError("대체 케이스는 같은 대상이어야 한다");
      } else if (p.replacementCaseId !== undefined) {
        throw new RecordError("대체 케이스는 대체 제안에만 쓴다");
      }
      const res = this.#run(
        "INSERT INTO proposals(case_id, kind, replacement_case_id, reason, state, created_at) VALUES (?, ?, ?, ?, 'open', ?)",
        p.caseId,
        p.kind,
        p.replacementCaseId ?? null,
        text(p.reason, "제안 사유", true),
        at,
      );
      return Number(res.lastInsertRowid);
    });
  }

  /** 사용자가 제안을 수락한다. 제안대로 케이스를 사용 중지하거나 대체한다. */
  acceptProposal(seq: number, reason: string): CaseStatus {
    const row = this.#one("SELECT * FROM proposals WHERE seq = ?", seq);
    if (!row || row["state"] !== "open") throw new RecordError(`열린 제안이 없다: ${seq}`);
    const to: CaseStatus = row["kind"] === "retire" ? "retired" : "superseded";
    const replacement = opt<string>(row["replacement_case_id"]);
    this.transition(String(row["case_id"]), to, {
      actor: "user",
      reason,
      ...(to === "superseded" && replacement !== undefined ? { replacementCaseId: replacement } : {}),
    });
    return to;
  }

  /** 사용자가 제안을 거절한다. */
  rejectProposal(seq: number, reason: string): void {
    const r = text(reason, "사유", true);
    const res = this.#run(
      "UPDATE proposals SET state = 'rejected', decision_reason = ?, decided_at = ? WHERE seq = ? AND state = 'open'",
      r,
      this.#clock(),
      seq,
    );
    if (res.changes === 0) throw new RecordError(`열린 제안이 없다: ${seq}`);
  }

  /** 사용자 전용 삭제. 흔적 한 줄을 남긴다. */
  deleteCase(caseId: string, reason: string): number {
    const r = text(reason, "삭제 사유", true);
    const at = this.#clock();
    return this.#tx(() => {
      const c = this.#caseRow(caseId);
      const ref = this.#one("SELECT id FROM cases WHERE superseded_by = ? LIMIT 1", caseId);
      if (ref) throw new RecordError(`케이스 ${String(ref["id"])}가 이 케이스를 대체 대상으로 가리킨다`);
      const res = this.#run(
        `INSERT INTO tombstones(case_id, target_id, operation_id, file_path, file_sha256, last_status, reason, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        caseId,
        c["target_id"]!,
        c["operation_id"]!,
        c["file_path"]!,
        c["file_sha256"]!,
        c["status"]!,
        r,
        at,
      );
      this.#run("DELETE FROM cases WHERE id = ?", caseId);
      return Number(res.lastInsertRowid);
    });
  }

  /** 흔적까지 지운다. */
  purgeTombstone(seq: number): void {
    const res = this.#run("DELETE FROM tombstones WHERE seq = ?", seq);
    if (res.changes === 0) throw new RecordError(`흔적이 없다: ${seq}`);
  }

  // ── 조회 ──────────────────────────────────────────────

  getTarget(id: string): Target | undefined {
    const row = this.#one("SELECT * FROM targets WHERE id = ?", id);
    return row && { id: String(row["id"]), name: String(row["name"]), createdAt: String(row["created_at"]) };
  }

  getCase(id: string): CaseRecord | undefined {
    const row = this.#one("SELECT * FROM cases WHERE id = ?", id);
    return row && toCase(row);
  }

  listCases(f: { targetId?: string; status?: CaseStatus; operationId?: string } = {}): CaseRecord[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (f.targetId !== undefined) (where.push("target_id = ?"), params.push(f.targetId));
    if (f.status !== undefined) (where.push("status = ?"), params.push(f.status));
    if (f.operationId !== undefined) (where.push("operation_id = ?"), params.push(f.operationId));
    const sql = `SELECT * FROM cases ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at, id`;
    return this.#all(sql, ...params).map(toCase);
  }

  history(caseId: string): StatusEvent[] {
    return this.#all("SELECT * FROM status_events WHERE case_id = ? ORDER BY seq", caseId).map((r) =>
      compact<StatusEvent>({
        seq: Number(r["seq"]),
        caseId: String(r["case_id"]),
        from: opt<CaseStatus>(r["from_status"]),
        to: r["to_status"] as CaseStatus,
        actor: r["actor"] as Actor,
        reason: opt<string>(r["reason"]),
        runId: opt<string>(r["run_id"]),
        at: String(r["at"]),
      }),
    );
  }

  getRun(id: string): Run | undefined {
    const row = this.#one("SELECT * FROM runs WHERE id = ?", id);
    return row && this.#toRun(row);
  }

  listRuns(targetId: string): Run[] {
    return this.#all("SELECT * FROM runs WHERE target_id = ? ORDER BY started_at, id", targetId).map((r) => this.#toRun(r));
  }

  getObservation(id: string): Observation | undefined {
    const row = this.#one("SELECT * FROM observations WHERE id = ?", id);
    return row && toObservation(row);
  }

  listObservations(targetId: string): Observation[] {
    return this.#all("SELECT * FROM observations WHERE target_id = ? ORDER BY recorded_at, id", targetId).map(toObservation);
  }

  /** 이 관측을 근거로 쓴 실행 id. */
  runsUsingObservation(observationId: string): string[] {
    return this.#all(
      "SELECT ro.run_id FROM run_observations ro JOIN runs r ON r.id = ro.run_id WHERE ro.observation_id = ? ORDER BY r.started_at, r.id",
      observationId,
    ).map((r) => String(r["run_id"]));
  }

  getProposal(seq: number): Proposal | undefined {
    return this.listProposals({ seq })[0];
  }

  listProposals(f: { caseId?: string; state?: Proposal["state"]; targetId?: string; seq?: number } = {}): Proposal[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (f.seq !== undefined) (where.push("seq = ?"), params.push(f.seq));
    if (f.caseId !== undefined) (where.push("case_id = ?"), params.push(f.caseId));
    if (f.state !== undefined) (where.push("state = ?"), params.push(f.state));
    if (f.targetId !== undefined) (where.push("case_id IN (SELECT id FROM cases WHERE target_id = ?)"), params.push(f.targetId));
    const sql = `SELECT * FROM proposals ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq`;
    return this.#all(sql, ...params).map((r) =>
      compact<Proposal>({
        seq: Number(r["seq"]),
        caseId: String(r["case_id"]),
        kind: r["kind"] as Proposal["kind"],
        replacementCaseId: opt<string>(r["replacement_case_id"]),
        reason: String(r["reason"]),
        state: r["state"] as Proposal["state"],
        decisionReason: opt<string>(r["decision_reason"]),
        createdAt: String(r["created_at"]),
        decidedAt: opt<string>(r["decided_at"]),
      }),
    );
  }

  listTombstones(targetId?: string): Tombstone[] {
    const rows =
      targetId === undefined
        ? this.#all("SELECT * FROM tombstones ORDER BY seq")
        : this.#all("SELECT * FROM tombstones WHERE target_id = ? ORDER BY seq", targetId);
    return rows.map((r) => ({
      seq: Number(r["seq"]),
      caseId: String(r["case_id"]),
      targetId: String(r["target_id"]),
      operationId: String(r["operation_id"]),
      filePath: String(r["file_path"]),
      fileSha256: String(r["file_sha256"]),
      lastStatus: r["last_status"] as CaseStatus,
      reason: String(r["reason"]),
      deletedAt: String(r["deleted_at"]),
    }));
  }

  listExecutions(f: { runId?: string; caseId?: string }): Execution[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (f.runId !== undefined) (where.push("run_id = ?"), params.push(f.runId));
    if (f.caseId !== undefined) (where.push("case_id = ?"), params.push(f.caseId));
    const sql = `SELECT * FROM executions ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq`;
    return this.#all(sql, ...params).map((r) =>
      compact<Execution>({
        seq: Number(r["seq"]),
        runId: String(r["run_id"]),
        caseId: String(r["case_id"]),
        result: r["result"] as ExecutionResult,
        detail: opt<string>(r["detail"]),
        at: String(r["at"]),
      }),
    );
  }

  /** Web·App 첫 화면(D9)의 머지 한 건. */
  runSummary(runId: string): RunSummary {
    const run = this.getRun(runId);
    if (!run) throw new RecordError(`실행이 없다: ${runId}`);
    const generated = this.#all("SELECT * FROM cases WHERE run_id = ? ORDER BY created_at, id", runId).map(toCase);
    const executions = this.listExecutions({ runId });
    const pending = this.#one(
      "SELECT COUNT(*) AS n FROM cases WHERE target_id = ? AND status = 'pending-review'",
      run.targetId,
    )!;
    return { run, generated, executions, pendingReview: Number(pending["n"]) };
  }

  // ── 내부 ──────────────────────────────────────────────

  #toRun(r: Row): Run {
    const obs = this.#all("SELECT observation_id FROM run_observations WHERE run_id = ? ORDER BY observation_id", String(r["id"]));
    return { ...toRun(r), observationIds: obs.map((o) => String(o["observation_id"])) };
  }

  #caseRow(id: string): Row {
    const row = this.#one("SELECT * FROM cases WHERE id = ?", id);
    if (!row) throw new RecordError(`케이스가 없다: ${id}`);
    return row;
  }

  #setStatus(
    caseId: string,
    from: CaseStatus,
    to: CaseStatus,
    actor: Actor,
    reason: string | null | undefined,
    runId: string | null,
    at: string,
    supersededBy: string | null = null,
  ): void {
    this.#run("UPDATE cases SET status = ?, superseded_by = COALESCE(?, superseded_by) WHERE id = ?", to, supersededBy, caseId);
    this.#event(caseId, from, to, actor, reason ?? undefined, runId ?? undefined, at);
  }

  #event(caseId: string, from: CaseStatus | undefined, to: CaseStatus, actor: Actor, reason: string | undefined, runId: string | undefined, at: string): void {
    this.#run(
      "INSERT INTO status_events(case_id, from_status, to_status, actor, reason, run_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      caseId,
      from ?? null,
      to,
      actor,
      reason ?? null,
      runId ?? null,
      at,
    );
  }
}

function toCase(r: Row): CaseRecord {
  return compact<CaseRecord>({
    id: String(r["id"]),
    targetId: String(r["target_id"]),
    runId: String(r["run_id"]),
    operationId: String(r["operation_id"]),
    form: r["form"] as CaseRecord["form"],
    filePath: String(r["file_path"]),
    fileSha256: String(r["file_sha256"]),
    generatorVersion: String(r["generator_version"]),
    model: opt<string>(r["model"]),
    promptVersion: opt<string>(r["prompt_version"]),
    status: r["status"] as CaseStatus,
    supersededBy: opt<string>(r["superseded_by"]),
    createdAt: String(r["created_at"]),
  });
}

function toObservation(r: Row): Observation {
  return compact<Observation>({
    id: String(r["id"]),
    targetId: String(r["target_id"]),
    rev: opt<string>(r["rev"]),
    mapSha256: String(r["map_sha256"]),
    observer: String(r["observer"]),
    operations: Number(r["operations"]),
    requests: Number(r["requests"]),
    recordedAt: String(r["recorded_at"]),
  });
}

function toRun(r: Row): Omit<Run, "observationIds"> {
  const trigger = compact<Run["trigger"]>({
    kind: r["trigger_kind"] as RunInput["trigger"]["kind"],
    prNumber: opt<number>(r["pr_number"] === null ? null : Number(r["pr_number"])),
    title: opt<string>(r["title"]),
  });
  return compact<Omit<Run, "observationIds">>({
    id: String(r["id"]),
    targetId: String(r["target_id"]),
    base: String(r["base"]),
    head: String(r["head"]),
    trigger,
    engineVersion: String(r["engine_version"]),
    contractVersion: String(r["contract_version"]),
    reportSha256: opt<string>(r["report_sha256"]),
    startedAt: String(r["started_at"]),
    finishedAt: opt<string>(r["finished_at"]),
  });
}
