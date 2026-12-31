CREATE TABLE "pr"."pull_version" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr"."pull_version_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"pull_id" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"replaced_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pr"."pull" ADD COLUMN "timeline_complete" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pr"."pull_version" ADD CONSTRAINT "pull_version_pull_id_pull_id_fk" FOREIGN KEY ("pull_id") REFERENCES "pr"."pull"("id") ON DELETE cascade ON UPDATE no action;