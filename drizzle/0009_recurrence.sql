CREATE TABLE "event_exceptions" (
	"event_id" uuid NOT NULL,
	"original_start" timestamp with time zone NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL,
	"changes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "event_exceptions_event_id_original_start_pk" PRIMARY KEY("event_id","original_start")
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "rrule" text;--> statement-breakpoint
ALTER TABLE "event_exceptions" ADD CONSTRAINT "event_exceptions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Hand-written: live updates (see 0008_live_updates.sql) for a repeating
-- event's exceptions, which change occurrences without touching the event's
-- row. Owners and editors always hear; free/busy members when the busy
-- blocks may have changed (cancelled, or anything but the details);
-- viewers on any change (a private occurrence's details are over-reported,
-- which costs them a refetch, nothing more). Once the event itself is gone
-- (a cascade), its own trigger has told everyone.
CREATE FUNCTION live_exception_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cal uuid;
  -- No row is the occurrence as the series has it: not cancelled, no changes.
  old_busy text := md5(jsonb_build_object('cancelled', false, 'changes', '{}'::jsonb)::text);
  new_busy text := md5(jsonb_build_object('cancelled', false, 'changes', '{}'::jsonb)::text);
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  SELECT calendar_id INTO cal FROM events WHERE id = CASE TG_OP WHEN 'DELETE' THEN OLD.event_id ELSE NEW.event_id END;
  IF cal IS NULL THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN
    old_busy := md5(jsonb_build_object('cancelled', OLD.cancelled, 'changes', OLD.changes - 'title' - 'location' - 'description' - 'visibility')::text);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_busy := md5(jsonb_build_object('cancelled', NEW.cancelled, 'changes', NEW.changes - 'title' - 'location' - 'description' - 'visibility')::text);
  END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', cal,
    'subs', json_build_array(),
    'members', json_build_object('viewer', true, 'freebusy', old_busy IS DISTINCT FROM new_busy)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_event_exceptions AFTER INSERT OR UPDATE OR DELETE ON event_exceptions
  FOR EACH ROW EXECUTE FUNCTION live_exception_changed();
