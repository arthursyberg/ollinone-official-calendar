CREATE TABLE "booking_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_sub" text NOT NULL,
	"token" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"durations" integer[] NOT NULL,
	"windows" jsonb NOT NULL,
	"time_zone" text NOT NULL,
	"buffer_before" integer DEFAULT 0 NOT NULL,
	"buffer_after" integer DEFAULT 0 NOT NULL,
	"minimum_notice" integer DEFAULT 0 NOT NULL,
	"horizon_days" integer NOT NULL,
	"calendar_ids" uuid[] NOT NULL,
	"calendar_id" uuid,
	"requires_approval" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid NOT NULL,
	"token" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"note" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"event_id" uuid,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "booking_pages" ADD CONSTRAINT "booking_pages_owner_sub_users_sub_fk" FOREIGN KEY ("owner_sub") REFERENCES "public"."users"("sub") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_pages" ADD CONSTRAINT "booking_pages_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_page_id_booking_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."booking_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_pages_token_idx" ON "booking_pages" USING btree ("token");--> statement-breakpoint
CREATE INDEX "booking_pages_owner_idx" ON "booking_pages" USING btree ("owner_sub");--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_token_idx" ON "bookings" USING btree ("token");--> statement-breakpoint
CREATE INDEX "bookings_page_starts_idx" ON "bookings" USING btree ("page_id","starts_at");--> statement-breakpoint
CREATE INDEX "bookings_event_idx" ON "bookings" USING btree ("event_id");
-- Hand-written: an owner deleting a booking's event cancels the booking
-- (BEFORE, so it runs while `event_id` still names the event; the foreign
-- key then sets it null).
CREATE FUNCTION booking_event_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE bookings SET status = 'cancelled' WHERE event_id = OLD.id AND status = 'confirmed';
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER booking_event_deleted BEFORE DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION booking_event_deleted();
--> statement-breakpoint

-- Hand-written: live updates (see 0008_live_updates.sql). A booking made,
-- approved, declined or cancelled, or a booking page changed: only the
-- page's owner hears (calendar null), as for tasks.
CREATE FUNCTION live_booking_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  SELECT owner_sub INTO owner FROM booking_pages WHERE id = CASE TG_OP WHEN 'DELETE' THEN OLD.page_id ELSE NEW.page_id END;
  IF owner IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_notify('calendar_changes', json_build_object('calendar', NULL, 'subs', json_build_array(owner))::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_bookings AFTER INSERT OR UPDATE OR DELETE ON bookings
  FOR EACH ROW EXECUTE FUNCTION live_booking_changed();
--> statement-breakpoint
CREATE FUNCTION live_booking_page_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', NULL,
    'subs', json_build_array(CASE TG_OP WHEN 'DELETE' THEN OLD.owner_sub ELSE NEW.owner_sub END)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_booking_pages AFTER INSERT OR UPDATE OR DELETE ON booking_pages
  FOR EACH ROW EXECUTE FUNCTION live_booking_page_changed();
