ALTER TABLE "api_factory"."run" DROP CONSTRAINT "run_run_id_run_id_fk";
--> statement-breakpoint
ALTER TABLE "kt"."run" DROP CONSTRAINT "run_run_id_run_id_fk";
--> statement-breakpoint
ALTER TABLE "rd"."run" DROP CONSTRAINT "run_run_id_run_id_fk";
--> statement-breakpoint
ALTER TABLE "safe_room"."run" DROP CONSTRAINT "run_run_id_run_id_fk";
--> statement-breakpoint
ALTER TABLE "tc"."run" DROP CONSTRAINT "run_run_id_run_id_fk";
--> statement-breakpoint
ALTER TABLE "common"."feature" ALTER COLUMN "id" DROP IDENTITY;--> statement-breakpoint
-- Hand-written (REQ-0023 review): move existing feature rows to the fixed ids of packages/shared/runs.ts, keeping their runs attached.
ALTER TABLE "common"."run" DROP CONSTRAINT "run_feature_id_feature_id_fk";--> statement-breakpoint
CREATE TEMP TABLE "feature_fixed" ("key" text PRIMARY KEY, "id" smallint NOT NULL) ON COMMIT DROP;--> statement-breakpoint
INSERT INTO "feature_fixed" VALUES ('ct', 1), ('tc', 2), ('key-tagger', 3), ('rd', 4), ('api-factory', 5), ('safe-room', 6);--> statement-breakpoint
UPDATE "common"."run" r SET "feature_id" = m."id" + 10000 FROM "common"."feature" f JOIN "feature_fixed" m ON m."key" = f."key" WHERE r."feature_id" = f."id";--> statement-breakpoint
UPDATE "common"."feature" f SET "id" = m."id" + 10000 FROM "feature_fixed" m WHERE m."key" = f."key";--> statement-breakpoint
UPDATE "common"."feature" SET "id" = "id" - 10000 WHERE "id" > 10000;--> statement-breakpoint
UPDATE "common"."run" SET "feature_id" = "feature_id" - 10000 WHERE "feature_id" > 10000;--> statement-breakpoint
ALTER TABLE "common"."run" ADD CONSTRAINT "run_feature_id_feature_id_fk" FOREIGN KEY ("feature_id") REFERENCES "common"."feature"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_factory"."run" ADD COLUMN "feature_id" smallint DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "kt"."run" ADD COLUMN "feature_id" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "rd"."run" ADD COLUMN "feature_id" smallint DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "safe_room"."run" ADD COLUMN "feature_id" smallint DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "tc"."run" ADD COLUMN "feature_id" smallint DEFAULT 2 NOT NULL;--> statement-breakpoint
-- The (id, feature_id) key must exist before the feature tables point at it.
ALTER TABLE "common"."run" ADD CONSTRAINT "run_id_feature_key" UNIQUE("id","feature_id");--> statement-breakpoint
ALTER TABLE "api_factory"."run" ADD CONSTRAINT "run_common_run_fk" FOREIGN KEY ("run_id","feature_id") REFERENCES "common"."run"("id","feature_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kt"."run" ADD CONSTRAINT "run_common_run_fk" FOREIGN KEY ("run_id","feature_id") REFERENCES "common"."run"("id","feature_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rd"."run" ADD CONSTRAINT "run_common_run_fk" FOREIGN KEY ("run_id","feature_id") REFERENCES "common"."run"("id","feature_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safe_room"."run" ADD CONSTRAINT "run_common_run_fk" FOREIGN KEY ("run_id","feature_id") REFERENCES "common"."run"("id","feature_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tc"."run" ADD CONSTRAINT "run_common_run_fk" FOREIGN KEY ("run_id","feature_id") REFERENCES "common"."run"("id","feature_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_factory"."run" ADD CONSTRAINT "run_feature_check" CHECK ("api_factory"."run"."feature_id" = 5);--> statement-breakpoint
ALTER TABLE "kt"."run" ADD CONSTRAINT "run_feature_check" CHECK ("kt"."run"."feature_id" = 3);--> statement-breakpoint
ALTER TABLE "rd"."run" ADD CONSTRAINT "run_feature_check" CHECK ("rd"."run"."feature_id" = 4);--> statement-breakpoint
ALTER TABLE "safe_room"."run" ADD CONSTRAINT "run_feature_check" CHECK ("safe_room"."run"."feature_id" = 6);--> statement-breakpoint
ALTER TABLE "tc"."run" ADD CONSTRAINT "run_feature_check" CHECK ("tc"."run"."feature_id" = 2);