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
CREATE INDEX "event_guests_sub_idx" ON "event_guests" USING btree ("sub");--> statement-breakpoint

-- Hand-written: live updates (see 0008_live_updates.sql) for invitations.
-- Guests see an event outside any calendar of theirs, so they hear by name
-- (`subs`, calendar null: "anything").

-- A guest invited, answering, proposing or removed: that guest and the
-- event's other guests (who may see the guest list; over-reported when
-- they may not, which costs a refetch), plus the calendar's owner and
-- editors and its viewers (who see the guest list), not free/busy members.
-- Once the event itself is gone (a cascade), each guest row tells its guest.
CREATE FUNCTION live_guest_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  g event_guests;
  cal uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN g := OLD; ELSE g := NEW; END IF;
  SELECT calendar_id INTO cal FROM events WHERE id = g.event_id;
  IF cal IS NULL THEN
    PERFORM pg_notify('calendar_changes', json_build_object('calendar', NULL, 'subs', json_build_array(g.sub))::text);
    RETURN NULL;
  END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', cal,
    'subs', to_json(array_append(ARRAY(SELECT sub FROM event_guests WHERE event_id = g.event_id AND sub <> g.sub), g.sub)),
    'members', json_build_object('viewer', true, 'freebusy', false)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_event_guests AFTER INSERT OR UPDATE OR DELETE ON event_guests
  FOR EACH ROW EXECUTE FUNCTION live_guest_changed();
--> statement-breakpoint

-- An event changing reaches its guests (its calendar's members hear through
-- live_events_changed). New events have no guests yet; deleted ones'
-- guest rows go by cascade and tell their guests.
CREATE FUNCTION live_event_guests_hear() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  subs text[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT eg.sub), '{}') INTO subs
  FROM old_rows o
  JOIN new_rows n ON n.id = o.id
  JOIN event_guests eg ON eg.event_id = n.id
  WHERE (to_jsonb(o) - 'updated_at') IS DISTINCT FROM (to_jsonb(n) - 'updated_at');
  IF cardinality(subs) > 0 THEN
    PERFORM pg_notify('calendar_changes', json_build_object('calendar', NULL, 'subs', to_json(subs))::text);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_events_updated_guests AFTER UPDATE ON events
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION live_event_guests_hear();
--> statement-breakpoint

-- A repeating event's exception changing reaches its guests.
CREATE FUNCTION live_exception_guests_hear() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  subs text[];
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  SELECT coalesce(array_agg(sub), '{}') INTO subs FROM event_guests
  WHERE event_id = CASE TG_OP WHEN 'DELETE' THEN OLD.event_id ELSE NEW.event_id END;
  IF cardinality(subs) > 0 THEN
    PERFORM pg_notify('calendar_changes', json_build_object('calendar', NULL, 'subs', to_json(subs))::text);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_event_exceptions_guests AFTER INSERT OR UPDATE OR DELETE ON event_exceptions
  FOR EACH ROW EXECUTE FUNCTION live_exception_guests_hear();