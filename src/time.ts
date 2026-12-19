/**
 * Parsing the times and zones the API accepts. Zones come from the
 * runtime's ICU/IANA data, kept current by image updates.
 */

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/;

/**
 * An RFC 3339 date-time with an explicit offset (`Z` or `±hh:mm`), as a
 * Date; null for anything else, including local times without an offset.
 */
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !INSTANT.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The canonical name of an IANA time zone (`utc` → `UTC`), or null if the
 * runtime doesn't know it. Offsets like `+02:00` are not zones.
 */
export function canonicalTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || !ZONE_NAME.test(value)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
