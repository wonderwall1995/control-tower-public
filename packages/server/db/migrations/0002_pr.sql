CREATE SCHEMA "pr";
--> statement-breakpoint
CREATE TABLE "pr"."comment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pull_id" integer NOT NULL,
	"body" text NOT NULL,
	"anchor_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pr"."item" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr"."item_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"pull_id" integer NOT NULL,
	"github_id" text NOT NULL,
	"kind" text NOT NULL,
	"author" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"url" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pr"."item_version" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr"."item_version_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" integer NOT NULL,
	"body" text NOT NULL,
	"replaced_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pr"."memo" (
	"pull_id" integer PRIMARY KEY NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pr"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"feature_id" smallint DEFAULT 7 NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "run_feature_check" CHECK ("pr"."run"."feature_id" = 7)
);
--> statement-breakpoint
CREATE TABLE "pr"."pull" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr"."pull_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"repository_id" integer NOT NULL,
	"number" integer NOT NULL,
	"github_id" text NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"author" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"url" text NOT NULL,
	"head_ref" text NOT NULL,
	"base_ref" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"merged_at" timestamp (3) with time zone,
	"first_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "pr"."repository" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr"."repository_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"full_name" text NOT NULL,
	CONSTRAINT "repository_full_name_unique" UNIQUE("full_name")
);
--> statement-breakpoint
ALTER TABLE "pr"."comment" ADD CONSTRAINT "comment_pull_id_pull_id_fk" FOREIGN KEY ("pull_id") REFERENCES "pr"."pull"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr"."item" ADD CONSTRAINT "item_pull_id_pull_id_fk" FOREIGN KEY ("pull_id") REFERENCES "pr"."pull"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr"."item_version" ADD CONSTRAINT "item_version_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "pr"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr"."memo" ADD CONSTRAINT "memo_pull_id_pull_id_fk" FOREIGN KEY ("pull_id") REFERENCES "pr"."pull"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr"."run" ADD CONSTRAINT "run_common_run_fk" FOREIGN KEY ("run_id","feature_id") REFERENCES "common"."run"("id","feature_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr"."pull" ADD CONSTRAINT "pull_repository_id_repository_id_fk" FOREIGN KEY ("repository_id") REFERENCES "pr"."repository"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_pull_anchor_idx" ON "pr"."comment" USING btree ("pull_id","anchor_at");--> statement-breakpoint
CREATE UNIQUE INDEX "item_pull_github_idx" ON "pr"."item" USING btree ("pull_id","github_id");--> statement-breakpoint
CREATE INDEX "item_pull_time_idx" ON "pr"."item" USING btree ("pull_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pull_repository_number_idx" ON "pr"."pull" USING btree ("repository_id","number");--> statement-breakpoint
CREATE INDEX "pull_updated_idx" ON "pr"."pull" USING btree ("updated_at" DESC NULLS LAST);