-- Calendar's look no longer borrows the Hub's terracotta: the first swatch
-- (every User's default calendar color) is now cobalt. Calendars, and
-- Users' own colors for shared ones, still in the old first swatch move
-- to the new one. Only the value changes;
-- any other color stays as its owner chose it.
UPDATE "calendars" SET "color" = '#3d56d6' WHERE "color" = '#c8553d';--> statement-breakpoint
UPDATE "calendar_preferences" SET "color" = '#3d56d6' WHERE "color" = '#c8553d';
