-- Hand-edited: existing events end in the zone they start in.
ALTER TABLE "events" ADD COLUMN "end_time_zone" text;--> statement-breakpoint
UPDATE "events" SET "end_time_zone" = "time_zone";--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "end_time_zone" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "all_day" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "time_zone" text;
