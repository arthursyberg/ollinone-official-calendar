CREATE TABLE "event_guests" (
	"event_id" uuid NOT NULL,
	"sub" text NOT NULL,
	"response" text DEFAULT 'needsAction' NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"proposed_start" timestamp with time zone,
	"proposed_end" timestamp with time zone,
	"proposed_for" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "event_guests_event_id_sub_pk" PRIMARY KEY("event_id","sub")
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "guests_see_guests" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "guests_invite" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "guests_modify" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "event_guests" ADD CONSTRAINT "event_guests_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_guests" ADD CONSTRAINT "event_guests_sub_users_sub_fk" FOREIGN KEY ("sub") REFERENCES "public"."users"("sub") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_guests_sub_idx" ON "event_guests" USING btree ("sub");