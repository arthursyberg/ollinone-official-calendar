CREATE TABLE "event_email_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token" text NOT NULL,
	"response" text DEFAULT 'needsAction' NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"to" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_email_guests" ADD CONSTRAINT "event_email_guests_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_email_guests_token_idx" ON "event_email_guests" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "event_email_guests_event_email_idx" ON "event_email_guests" USING btree ("event_id","email");--> statement-breakpoint
CREATE INDEX "mail_outbox_next_attempt_idx" ON "mail_outbox" USING btree ("next_attempt_at");--> statement-breakpoint

-- Hand-written: live updates (see 0008_live_updates.sql) for outside
-- guests. One invited, answering or removed: the calendar's owner, editors
-- and viewers (who see the guest list; not free/busy members) and the
-- event's Hub guests (by name). Once the event itself is gone (a cascade)
-- nobody is left to tell: its own deletion told them.
CREATE FUNCTION live_email_guest_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  g event_email_guests;
  cal uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN g := OLD; ELSE g := NEW; END IF;
  SELECT calendar_id INTO cal FROM events WHERE id = g.event_id;
  IF cal IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', cal,
    'subs', to_json(ARRAY(SELECT sub FROM event_guests WHERE event_id = g.event_id)),
    'members', json_build_object('viewer', true, 'freebusy', false)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_event_email_guests AFTER INSERT OR UPDATE OR DELETE ON event_email_guests
  FOR EACH ROW EXECUTE FUNCTION live_email_guest_changed();
