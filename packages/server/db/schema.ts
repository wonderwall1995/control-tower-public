// control-tower database (REQ-0023, DEC-0017): one PostgreSQL database, several schemas.
//   common     shared, normalized reference rows (feature, project, source) and what every feature did (run, event)
//   log        the common log (was .local/logs JSON files)
//   <feature>  one schema per merged feature; its `run` row details a common.run (what it worked on). Columns grow per feature later.
import { bigint, boolean, char, check, foreignKey, index, integer, jsonb, pgSchema, type PgSchema, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { eventLevels, features, runStatuses } from '@control-tower/shared/runs.ts';
import { logKinds, logLevels } from '@control-tower/shared/logs.ts';

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3, mode: 'date' });
const json = () => jsonb().$type<Record<string, unknown>>().notNull().default({});

export const common = pgSchema('common');
export const runStatus = common.enum('run_status', runStatuses);
export const eventLevel = common.enum('event_level', eventLevels);
export const feature = common.table('feature', {
  // Fixed ids from packages/shared/runs.ts (not a sequence): restarts re-register the rows without using up numbers.
  id: smallint().primaryKey(),
  key: text().notNull().unique(),
  name: text().notNull(),
});
export const project = common.table('project', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  key: text().notNull().unique(),
});
export const source = common.table('source', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  key: text().notNull().unique(),
});
export const run = common.table('run', {
  id: uuid().primaryKey().defaultRandom(),
  featureId: smallint('feature_id').notNull().references(() => feature.id),
  kind: text().notNull(),
  title: text().notNull(),
  status: runStatus().notNull().default('running'),
  startedAt: at('started_at').notNull().defaultNow(),
  finishedAt: at('finished_at'),
  summary: json(),
}, t => [index('run_feature_started_idx').on(t.featureId, t.startedAt.desc(), t.id.desc()), index('run_started_idx').on(t.startedAt.desc(), t.id.desc()),
  // Target of the feature tables' (run_id, feature_id) key: a feature row can only point at a run of that feature.
  unique('run_id_feature_key').on(t.id, t.featureId)]);
export const event = common.table('event', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  runId: uuid('run_id').notNull().references(() => run.id, { onDelete: 'cascade' }),
  level: eventLevel().notNull().default('info'),
  message: text().notNull(),
  occurredAt: at('occurred_at').notNull().defaultNow(),
  data: json(),
}, t => [index('event_run_idx').on(t.runId, t.id)]);

export const log = pgSchema('log');
export const logKind = log.enum('kind', logKinds);
export const logLevel = log.enum('level', logLevels);
export const entry = log.table('entry', {
  // sha256(project, source, externalId): the same id the file store used, so imports and cursors stay stable.
  id: char({ length: 64 }).primaryKey(),
  projectId: integer('project_id').notNull().references(() => project.id),
  sourceId: integer('source_id').notNull().references(() => source.id),
  kind: logKind().notNull(),
  level: logLevel().notNull(),
  event: text().notNull(),
  message: text().notNull(),
  externalId: text('external_id').notNull(),
  occurredAt: at('occurred_at').notNull(),
  receivedAt: at('received_at').notNull().defaultNow(),
  context: jsonb().$type<Record<string, string | number | boolean>>().notNull().default({}),
}, t => [uniqueIndex('entry_external_idx').on(t.projectId, t.sourceId, t.externalId), index('entry_received_idx').on(t.receivedAt.desc(), t.id.desc())]);

// Feature schemas are exported one by one: drizzle-kit creates only exported schema objects.
export const tcSchema = pgSchema('tc');
export const ktSchema = pgSchema('kt');
export const rdSchema = pgSchema('rd');
export const apiFactorySchema = pgSchema('api_factory');
export const safeRoomSchema = pgSchema('safe_room');
export const gitTrackerSchema = pgSchema('git_tracker');
const featureId = (key: string) => features.find(f => f.key === key)!.id;
/** `<schema>.run`: 1:1 detail of a common.run of this feature only (feature_id is fixed and part of the foreign key). */
const featureRun = <S extends string>(schema: PgSchema<S>, key: string) => schema.table('run', {
  runId: uuid('run_id').primaryKey(),
  featureId: smallint('feature_id').notNull().default(featureId(key)),
  target: text(),
  detail: json(),
}, t => [
  foreignKey({ name: 'run_common_run_fk', columns: [t.runId, t.featureId], foreignColumns: [run.id, run.featureId] }).onDelete('cascade'),
  check('run_feature_check', sql`${t.featureId} = ${sql.raw(String(featureId(key)))}`),
]);
export const tcRun = featureRun(tcSchema, 'tc');
export const ktRun = featureRun(ktSchema, 'key-tagger');
export const rdRun = featureRun(rdSchema, 'rd');
export const apiFactoryRun = featureRun(apiFactorySchema, 'api-factory');
export const safeRoomRun = featureRun(safeRoomSchema, 'safe-room');
export const gitTrackerRun = featureRun(gitTrackerSchema, 'git-tracker');
export const featureRuns: Record<string, typeof tcRun | typeof ktRun | typeof rdRun | typeof apiFactoryRun | typeof safeRoomRun | typeof gitTrackerRun> = { 'tc': tcRun, 'key-tagger': ktRun, 'rd': rdRun, 'api-factory': apiFactoryRun, 'safe-room': safeRoomRun, 'git-tracker': gitTrackerRun };

// ── Git-tracker (REQ-0024, schema git_tracker): GitHub pull requests as a read-only archive, plus my comments and memo ──
export const repository = gitTrackerSchema.table('repository', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  fullName: text('full_name').notNull().unique(),
});
export const pull = gitTrackerSchema.table('pull', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  repositoryId: integer('repository_id').notNull().references(() => repository.id),
  number: integer().notNull(),
  githubId: text('github_id').notNull(),
  title: text().notNull(),
  state: text().notNull(),
  draft: boolean().notNull().default(false),
  author: text().notNull(),
  body: text().notNull().default(''),
  url: text().notNull(),
  headRef: text('head_ref').notNull(),
  baseRef: text('base_ref').notNull(),
  createdAt: at('created_at').notNull(),
  updatedAt: at('updated_at').notNull(),
  closedAt: at('closed_at'),
  mergedAt: at('merged_at'),
  firstSeenAt: at('first_seen_at').notNull().defaultNow(),
  syncedAt: at('synced_at'),
  /** False when the timeline was cut at the page limit: the archive holds only part of it. */
  timelineComplete: boolean('timeline_complete').notNull().default(true),
}, t => [uniqueIndex('pull_repository_number_idx').on(t.repositoryId, t.number), index('pull_updated_idx').on(t.updatedAt.desc())]);
/** Read-only GitHub activity. Rows are only added or refreshed, never deleted: the archive outlives edits and deletions upstream. */
export const item = gitTrackerSchema.table('item', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  pullId: integer('pull_id').notNull().references(() => pull.id, { onDelete: 'cascade' }),
  githubId: text('github_id').notNull(),
  kind: text().notNull(),
  author: text().notNull(),
  body: text().notNull().default(''),
  occurredAt: at('occurred_at').notNull(),
  url: text(),
  data: json(),
  firstSeenAt: at('first_seen_at').notNull().defaultNow(),
  lastSeenAt: at('last_seen_at').notNull().defaultNow(),
}, t => [uniqueIndex('item_pull_github_idx').on(t.pullId, t.githubId), index('item_pull_time_idx').on(t.pullId, t.occurredAt)]);
/** Earlier title and description of a pull request whose text changed on GitHub (REQ-0024 review). */
export const pullVersion = gitTrackerSchema.table('pull_version', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  pullId: integer('pull_id').notNull().references(() => pull.id, { onDelete: 'cascade' }),
  title: text().notNull(),
  body: text().notNull(),
  replacedAt: at('replaced_at').notNull().defaultNow(),
});
/** Earlier bodies of an item whose GitHub text changed. */
export const itemVersion = gitTrackerSchema.table('item_version', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  itemId: integer('item_id').notNull().references(() => item.id, { onDelete: 'cascade' }),
  body: text().notNull(),
  replacedAt: at('replaced_at').notNull().defaultNow(),
});
/** My own timeline comments (not GitHub's). */
export const comment = gitTrackerSchema.table('comment', {
  id: uuid().primaryKey().defaultRandom(),
  pullId: integer('pull_id').notNull().references(() => pull.id, { onDelete: 'cascade' }),
  body: text().notNull(),
  anchorAt: at('anchor_at').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, t => [index('comment_pull_anchor_idx').on(t.pullId, t.anchorAt)]);
/** My memo for one pull request (right sidebar). */
export const memo = gitTrackerSchema.table('memo', {
  pullId: integer('pull_id').primaryKey().references(() => pull.id, { onDelete: 'cascade' }),
  body: text().notNull().default(''),
  updatedAt: at('updated_at').notNull().defaultNow(),
});
