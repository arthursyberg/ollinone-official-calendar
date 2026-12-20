CREATE TABLE "calendar_shares" (
	"calendar_id" uuid NOT NULL,
	"sub" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "calendar_shares_calendar_id_sub_pk" PRIMARY KEY("calendar_id","sub")
);
--> statement-breakpoint
ALTER TABLE "calendar_preferences" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "calendar_shares" ADD CONSTRAINT "calendar_shares_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_shares" ADD CONSTRAINT "calendar_shares_sub_users_sub_fk" FOREIGN KEY ("sub") REFERENCES "public"."users"("sub") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_shares_sub_idx" ON "calendar_shares" USING btree ("sub");