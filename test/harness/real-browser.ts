import { chromium, type Browser as Chromium, type BrowserContext, type Page } from "playwright";
import type { Browser } from "./browser.ts";
import type { RunningCalendar } from "./calendar.ts";

/**
 * A real browser (headless Chromium via Playwright) for UI flows. It runs
 * against the same seam 1 setup: Calendar in-process, the stand-in Hub and
 * a test database. It isn't another seam.
 *
 * Uses Playwright's own Chromium if installed (`npx playwright install
 * chromium`, as CI does), otherwise the system's Google Chrome.
 */
export async function launchChromium(): Promise<Chromium> {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ channel: "chrome" });
  }
}

export interface RealBrowserOptions {
  /** A harness browser already signed in to Calendar; its session cookie is carried over. */
  signedIn: Browser;
  /** The browser's time zone (an IANA name). */
  timezoneId?: string;
  locale?: string;
}

// Not forwarded: the real server sees its own Host and plain bodies.
const DROP_REQUEST = new Set(["host", "connection", "content-length", "accept-encoding"]);
const DROP_RESPONSE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

/**
 * Opens a page in a fresh context that reaches Calendar at its public
 * address (`config.appUrl`, which doesn't resolve) by passing each request
 * to where Calendar really listens.
 */
export async function openPage(
  chromiumBrowser: Chromium,
  calendar: RunningCalendar,
  options: RealBrowserOptions,
): Promise<{ page: Page; context: BrowserContext }> {
  const appUrl = new URL(calendar.config.appUrl);
  const context = await chromiumBrowser.newContext({
    timezoneId: options.timezoneId ?? "UTC",
    locale: options.locale ?? "en-GB",
    viewport: { width: 1280, height: 900 },
  });
  const session = options.signedIn.cookie(appUrl.origin, "calendar_session");
  if (!session) throw new Error("the harness browser isn't signed in to Calendar");
  await context.addCookies([
    { name: "calendar_session", value: session, domain: appUrl.hostname, path: "/", secure: true, httpOnly: true, sameSite: "Lax" },
  ]);

  await context.route(`${appUrl.origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = Object.fromEntries(
      Object.entries(await request.allHeaders()).filter(([name]) => !DROP_REQUEST.has(name) && !name.startsWith(":")),
    );
    const res = await fetch(`${calendar.url}${url.pathname}${url.search}`, {
      method: request.method(),
      headers,
      body: request.postDataBuffer() ?? undefined,
      redirect: "manual",
    });
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      if (!DROP_RESPONSE.has(name) && name !== "set-cookie") responseHeaders[name] = value;
    });
    const cookies = res.headers.getSetCookie();
    if (cookies.length > 0) responseHeaders["set-cookie"] = cookies.join("\n");
    await route.fulfill({ status: res.status, headers: responseHeaders, body: Buffer.from(await res.arrayBuffer()) });
  });

  return { page: await context.newPage(), context };
}
