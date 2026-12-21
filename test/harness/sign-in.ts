import type { Browser, Page } from "./browser.ts";
import type { RunningCalendar } from "./calendar.ts";
import type { StandInHub } from "./stand-in-hub.ts";

/**
 * Opens `path` in Calendar and, when the Hub asks, signs in there as
 * `username`. Returns the page the browser ends up on.
 */
export async function signIn(
  calendar: RunningCalendar,
  hub: StandInHub,
  browser: Browser,
  username: string,
  path = "/",
): Promise<Page> {
  const page = await browser.get(`${calendar.config.appUrl}${path}`);
  if (!page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)) {
    throw new Error(`expected the Hub's sign-in page, got ${page.status} ${page.url}`);
  }
  return browser.post(page.url, { username });
}
