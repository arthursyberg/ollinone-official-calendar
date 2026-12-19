CREATE TABLE "calendar_preferences" (
	"sub" text NOT NULL,
	"calendar_id" uuid NOT NULL,
	"position" integer,
	"hidden" boolean DEFAULT false NOT NULL,
	CONSTRAINT "calendar_preferences_sub_calendar_id_pk" PRIMARY KEY("sub","calendar_id")
);
--> statement-breakpoint
ALTER TABLE "calendar_preferences" ADD CONSTRAINT "calendar_preferences_sub_users_sub_fk" FOREIGN KEY ("sub") REFERENCES "public"."users"("sub") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_preferences" ADD CONSTRAINT "calendar_preferences_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_preferences_calendar_idx" ON "calendar_preferences" USING btree ("calendar_id");