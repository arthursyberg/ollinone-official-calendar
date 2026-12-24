-- Hand-written: Calendar is for one household now, on computers. No more
-- booking pages, guests by email, reminders or notifications: their tables
-- go, and with them the trigger that cancelled a deleted event's bookings
-- and the live-update functions of the tables dropped here.
DROP TRIGGER IF EXISTS booking_event_deleted ON events;--> statement-breakpoint
DROP FUNCTION IF EXISTS booking_event_deleted();--> statement-breakpoint
DROP TABLE "booking_pages" CASCADE;--> statement-breakpoint
DROP TABLE "bookings" CASCADE;--> statement-breakpoint
DROP TABLE "event_email_guests" CASCADE;--> statement-breakpoint
DROP TABLE "event_reminders" CASCADE;--> statement-breakpoint
DROP TABLE "mail_outbox" CASCADE;--> statement-breakpoint
DROP TABLE "notification_jobs" CASCADE;--> statement-breakpoint
DROP TABLE "notification_preferences" CASCADE;--> statement-breakpoint
DROP TABLE "push_devices" CASCADE;--> statement-breakpoint
DROP TABLE "reminder_sweep" CASCADE;--> statement-breakpoint
ALTER TABLE "calendar_preferences" DROP COLUMN "default_reminders";--> statement-breakpoint
ALTER TABLE "events" DROP COLUMN "silence_notifications";--> statement-breakpoint
DROP FUNCTION IF EXISTS live_booking_changed();--> statement-breakpoint
DROP FUNCTION IF EXISTS live_booking_page_changed();--> statement-breakpoint
DROP FUNCTION IF EXISTS live_email_guest_changed();
