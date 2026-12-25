-- Live updates (src/live.ts). Triggers announce every change on the
-- `calendar_changes` channel after commit, whatever made it (the API,
-- cascades, User Deletion), as JSON:
--   {"calendar": id, "subs": [sub, ...], "members": {"viewer": bool, "freebusy": bool}}
-- `subs` always hear of it; with `members`, so does everyone who can see the
-- calendar: its owner and editors always, viewers and free/busy members only
-- when what their role shows them changed; `calendar` is null for a User's
-- own data that belongs to no calendar (tasks). Ended sessions go out on
-- `calendar_sessions` (payload: the session id), so their streams close.

-- Events: one notice per calendar per statement, so bulk deletes stay cheap.
-- What each role sees of an event is fingerprinted from its row as JSON, so
-- columns added later count without touching this: a free/busy member sees
-- everything but the details (title, location, description, visibility) of
-- events shown as busy; a viewer sees everything but private events, which
-- they see as free/busy members do.
-- (all_day, time_zone and end_time_zone shape the busy block itself, so they
-- are rightly not details.)
CREATE FUNCTION live_events_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  olds jsonb := '[]';
  news jsonb := '[]';
  r record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT coalesce(jsonb_agg(to_jsonb(o)), '[]') INTO olds FROM old_rows o;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT coalesce(jsonb_agg(to_jsonb(n)), '[]') INTO news FROM new_rows n;
  END IF;
  FOR r IN
    WITH sides AS (
      SELECT 'old' AS side, e FROM jsonb_array_elements(olds) e
      UNION ALL
      SELECT 'new', e FROM jsonb_array_elements(news) e
    ), seen AS (
      SELECT
        side,
        e->>'calendar_id' AS calendar,
        e->>'id' AS id,
        e->>'visibility' AS visibility,
        md5((e - 'created_at' - 'updated_at' - 'created_by')::text) AS full_view,
        CASE WHEN e->>'show_as' = 'busy' THEN
          md5((e - 'title' - 'location' - 'description' - 'visibility' - 'created_at' - 'updated_at' - 'created_by')::text)
        END AS busy_view
      FROM sides
    ), views AS (
      SELECT
        side, calendar, id, full_view, busy_view,
        CASE WHEN visibility = 'private' THEN busy_view ELSE full_view END AS viewer_view
      FROM seen
    ), per_event AS (
      SELECT
        calendar,
        max(full_view) FILTER (WHERE side = 'old') AS old_full,
        max(full_view) FILTER (WHERE side = 'new') AS new_full,
        max(viewer_view) FILTER (WHERE side = 'old') AS old_viewer,
        max(viewer_view) FILTER (WHERE side = 'new') AS new_viewer,
        max(busy_view) FILTER (WHERE side = 'old') AS old_busy,
        max(busy_view) FILTER (WHERE side = 'new') AS new_busy
      FROM views
      GROUP BY calendar, id
    )
    SELECT
      calendar,
      bool_or(old_viewer IS DISTINCT FROM new_viewer) AS viewer,
      bool_or(old_busy IS DISTINCT FROM new_busy) AS freebusy
    FROM per_event
    GROUP BY calendar
    HAVING bool_or(old_full IS DISTINCT FROM new_full)
  LOOP
    PERFORM pg_notify('calendar_changes', json_build_object(
      'calendar', r.calendar,
      'subs', json_build_array(),
      'members', json_build_object('viewer', r.viewer, 'freebusy', r.freebusy)
    )::text);
  END LOOP;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_events_inserted AFTER INSERT ON events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION live_events_changed();
--> statement-breakpoint
CREATE TRIGGER live_events_updated AFTER UPDATE ON events
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION live_events_changed();
--> statement-breakpoint
CREATE TRIGGER live_events_deleted AFTER DELETE ON events
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION live_events_changed();
--> statement-breakpoint

-- A calendar itself (name, color, ...): everyone who can see it, and its
-- owner by name, since after a delete nobody can be looked up.
CREATE FUNCTION live_calendar_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c calendars;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN c := OLD; ELSE c := NEW; END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', c.id,
    -- No owner once a deleted User's calendar was left to its viewers.
    'subs', CASE WHEN c.owner_sub IS NULL THEN json_build_array() ELSE json_build_array(c.owner_sub) END,
    'members', json_build_object('viewer', true, 'freebusy', true)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_calendars AFTER INSERT OR UPDATE OR DELETE ON calendars
  FOR EACH ROW EXECUTE FUNCTION live_calendar_changed();
--> statement-breakpoint

-- A share or a User's own preferences for a calendar: only that User (a
-- share's recipient gains, loses or changes access).
CREATE FUNCTION live_member_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', CASE TG_OP WHEN 'DELETE' THEN OLD.calendar_id ELSE NEW.calendar_id END,
    'subs', json_build_array(CASE TG_OP WHEN 'DELETE' THEN OLD.sub ELSE NEW.sub END)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_calendar_shares AFTER INSERT OR UPDATE OR DELETE ON calendar_shares
  FOR EACH ROW EXECUTE FUNCTION live_member_changed();
--> statement-breakpoint
CREATE TRIGGER live_calendar_preferences AFTER INSERT OR UPDATE OR DELETE ON calendar_preferences
  FOR EACH ROW EXECUTE FUNCTION live_member_changed();
--> statement-breakpoint

-- Sessions ending (sign-out, renewal refused, User Deletion).
CREATE FUNCTION live_session_ended() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('calendar_sessions', OLD.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_sessions AFTER DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION live_session_ended();
--> statement-breakpoint

-- Tasks: private to their owner, in no calendar, so only the owner hears
-- (calendar null).
CREATE FUNCTION live_task_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
  PERFORM pg_notify('calendar_changes', json_build_object(
    'calendar', NULL,
    'subs', json_build_array(CASE TG_OP WHEN 'DELETE' THEN OLD.owner_sub ELSE NEW.owner_sub END)
  )::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_tasks AFTER INSERT OR UPDATE OR DELETE ON tasks
  FOR EACH ROW EXECUTE FUNCTION live_task_changed();
