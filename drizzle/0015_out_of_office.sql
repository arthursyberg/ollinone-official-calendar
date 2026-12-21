ALTER TABLE "event_guests" ADD COLUMN "message" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "kind" text DEFAULT 'event' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "decline_message" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "silence_notifications" boolean DEFAULT false NOT NULL;