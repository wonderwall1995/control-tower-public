CREATE SCHEMA "api_factory";
--> statement-breakpoint
CREATE SCHEMA "common";
--> statement-breakpoint
CREATE SCHEMA "kt";
--> statement-breakpoint
CREATE SCHEMA "log";
--> statement-breakpoint
CREATE SCHEMA "rd";
--> statement-breakpoint
CREATE SCHEMA "safe_room";
--> statement-breakpoint
CREATE SCHEMA "tc";
--> statement-breakpoint
CREATE TYPE "common"."event_level" AS ENUM('info', 'warning', 'error');--> statement-breakpoint
CREATE TYPE "log"."kind" AS ENUM('hook', 'task', 'system');--> statement-breakpoint
CREATE TYPE "log"."level" AS ENUM('info', 'warning', 'error');--> statement-breakpoint
CREATE TYPE "common"."run_status" AS ENUM('running', 'succeeded', 'failed', 'canceled');--> statement-breakpoint
CREATE TABLE "api_factory"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log"."entry" (
	"id" char(64) PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"source_id" integer NOT NULL,
	"kind" "log"."kind" NOT NULL,
	"level" "log"."level" NOT NULL,
	"event" text NOT NULL,
	"message" text NOT NULL,
	"external_id" text NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "common"."event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "common"."event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" uuid NOT NULL,
	"level" "common"."event_level" DEFAULT 'info' NOT NULL,
	"message" text NOT NULL,
	"occurred_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "common"."feature" (
	"id" smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "common"."feature_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 32767 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "feature_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "kt"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "common"."project" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "common"."project_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	CONSTRAINT "project_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "rd"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "common"."run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"feature_id" smallint NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"status" "common"."run_status" DEFAULT 'running' NOT NULL,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "safe_room"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "common"."source" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "common"."source_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	CONSTRAINT "source_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "tc"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_factory"."run" ADD CONSTRAINT "run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "common"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log"."entry" ADD CONSTRAINT "entry_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "common"."project"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log"."entry" ADD CONSTRAINT "entry_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "common"."source"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "common"."event" ADD CONSTRAINT "event_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "common"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kt"."run" ADD CONSTRAINT "run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "common"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rd"."run" ADD CONSTRAINT "run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "common"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "common"."run" ADD CONSTRAINT "run_feature_id_feature_id_fk" FOREIGN KEY ("feature_id") REFERENCES "common"."feature"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safe_room"."run" ADD CONSTRAINT "run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "common"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tc"."run" ADD CONSTRAINT "run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "common"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "entry_external_idx" ON "log"."entry" USING btree ("project_id","source_id","external_id");--> statement-breakpoint
CREATE INDEX "entry_received_idx" ON "log"."entry" USING btree ("received_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "event_run_idx" ON "common"."event" USING btree ("run_id","id");--> statement-breakpoint
CREATE INDEX "run_feature_started_idx" ON "common"."run" USING btree ("feature_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "run_started_idx" ON "common"."run" USING btree ("started_at" DESC NULLS LAST,"id" DESC NULLS LAST);