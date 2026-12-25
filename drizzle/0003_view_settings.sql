CREATE TABLE "view_settings" (
	"sub" text PRIMARY KEY NOT NULL,
	"week_start" integer NOT NULL,
	"show_weekends" boolean NOT NULL,
	"work_start" integer NOT NULL,
	"work_end" integer NOT NULL,
	"working_days" integer[] NOT NULL,
	"second_time_zone" text,
	"custom_days" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "view_settings" ADD CONSTRAINT "view_settings_sub_users_sub_fk" FOREIGN KEY ("sub") REFERENCES "public"."users"("sub") ON DELETE cascade ON UPDATE no action;