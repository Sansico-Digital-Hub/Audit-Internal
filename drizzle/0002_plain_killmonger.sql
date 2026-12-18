CREATE TABLE "finding_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_id" text NOT NULL,
	"audit_src" text DEFAULT 'p' NOT NULL,
	"item_n" integer NOT NULL,
	"action" text NOT NULL,
	"actor_role" text NOT NULL,
	"actor_area" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" bigint NOT NULL
);
