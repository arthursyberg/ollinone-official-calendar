import { chromium, type Browser as Chromium, type BrowserContext, type BrowserContextOptions, type Page } from "playwright";
import type { Browser } from "./browser.ts";
import type { RunningCalendar } from "./calendar.ts";

/**
 * A real browser (headless Chromium via Playwright) for UI flows. It runs
 * against the same seam 1 setup: Calendar in-process, the stand-in Hub and
 * a test database. It isn't another seam.
 *
 * Uses Playwright's own Chromium if installed (`npx playwright install
 * chromium`, as CI does), otherwise the system's Google Chrome. Always the
 * full browser in new headless mode (`channel: "chromium"`), never
 * Playwright's default `chromium-headless-shell`: the shell sends the hop
 * after a routed redirect (the public pages' POST → 303) to the network
 * instead of through `context.route`, where `config.appUrl` doesn't resolve.
 */
export async function launchChromium(): Promise<Chromium> {
  try {
    return await chromium.launch({ channel: "chromium" });
  } catch {
    return await chromium.launch({ channel: "chrome" });
  }
}

export interface RealBrowserOptions {
  /** A harness browser already signed in to Calendar, whose session cookie is carried over; "nobody" for no session (a guest outside the Hub). */
  signedIn: Browser | "nobody";
  /** The browser's time zone (an IANA name). */
  timezoneId?: string;
  locale?: string;
  /** Anything else for the context (a phone's viewport and touch, a color scheme); wins over the defaults above. */
  context?: BrowserContextOptions;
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
    ...options.context,
  });
  if (options.signedIn !== "nobody") {
    const session = options.signedIn.cookie(appUrl.origin, "calendar_session");
    if (!session) throw new Error("the harness browser isn't signed in to Calendar");
    await context.addCookies([
      { name: "calendar_session", value: session, domain: appUrl.hostname, path: "/", secure: true, httpOnly: true, sameSite: "Lax" },
    ]);
  }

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

  await bridgeEventSource(context, calendar);
  return { page: await context.newPage(), context };
}

type BridgeRequest = { action: "open"; id: number; url: string } | { action: "close"; id: number };
type BridgeMessage =
  | { type: "open" }
  | { type: "message"; event: string; data: string }
  | { type: "end"; retry: number }
  | { type: "fail" };

/**
 * Server-Sent Events, through the harness. Routed requests are answered
 * only once their whole body is in, which a stream never is, so the page's
 * `EventSource` is replaced by one that behaves the same (open, named
 * events, reconnecting after the server ends the stream, failing for good
 * on any status but 200) while the harness holds the real stream to
 * Calendar, carrying the context's current session cookie.
 */
async function bridgeEventSource(context: BrowserContext, calendar: RunningCalendar) {
  const appOrigin = new URL(calendar.config.appUrl).origin;
  const open = new Map<number, AbortController>();
  context.on("close", () => {
    for (const abort of open.values()) abort.abort();
    open.clear();
  });

  await context.exposeBinding("__harnessEventSource", async ({ page }, request: BridgeRequest) => {
    if (request.action === "close") {
      open.get(request.id)?.abort();
      open.delete(request.id);
      return;
    }
    const deliver = (message: BridgeMessage) =>
      page
        .evaluate(([id, m]) => (globalThis as unknown as { __harnessEventSourceDeliver(id: number, m: unknown): void }).__harnessEventSourceDeliver(id, m), [request.id, message] as const)
        .catch(() => {});
    const abort = new AbortController();
    open.get(request.id)?.abort();
    open.set(request.id, abort);
    const url = new URL(request.url);
    if (url.origin !== appOrigin) return deliver({ type: "fail" });
    const cookies = await context.cookies(appOrigin);
    const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    void (async () => {
      let retry = 3000;
      try {
        const res = await fetch(`${calendar.url}${url.pathname}${url.search}`, {
          headers: { accept: "text/event-stream", cookie },
          signal: abort.signal,
        });
        if (res.status !== 200 || !res.body) {
          await res.body?.cancel();
          return deliver({ type: "fail" });
        }
        await deliver({ type: "open" });
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk as Uint8Array, { stream: true });
          let match: RegExpExecArray | null;
          while ((match = /\r?\n\r?\n/.exec(buffer))) {
            const block = buffer.slice(0, match.index);
            buffer = buffer.slice(match.index + match[0].length);
            let event = "message";
            const data: string[] = [];
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith(":")) continue;
              const colon = line.indexOf(":");
              const field = colon < 0 ? line : line.slice(0, colon);
              const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
              if (field === "event") event = value;
              if (field === "data") data.push(value);
              if (field === "retry" && /^\d+$/.test(value)) retry = Number(value);
            }
            if (data.length > 0) await deliver({ type: "message", event, data: data.join("\n") });
          }
        }
      } catch {
        if (abort.signal.aborted) return;
      }
      if (!abort.signal.aborted) await deliver({ type: "end", retry });
    })();
  });

  await context.addInitScript(() => {
    type Message = { type: "open" } | { type: "message"; event: string; data: string } | { type: "end"; retry: number } | { type: "fail" };
    const w = globalThis as unknown as {
      __harnessEventSource(request: unknown): Promise<void>;
      __harnessEventSourceDeliver(id: number, message: Message): void;
      EventSource: unknown;
      location: { href: string; origin: string };
    };
    const sources = new Map<number, HarnessEventSource>();
    let nextId = 0;
    class HarnessEventSource extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSED = 2;
      readonly url: string;
      readonly withCredentials = false;
      readyState = 0;
      onopen: ((e: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      readonly id = ++nextId;
      constructor(url: string | URL) {
        super();
        this.url = new URL(url, w.location.href).href;
        sources.set(this.id, this);
        this.connect();
      }
      connect() {
        void w.__harnessEventSource({ action: "open", id: this.id, url: this.url });
      }
      close() {
        this.readyState = 2;
        sources.delete(this.id);
        void w.__harnessEventSource({ action: "close", id: this.id });
      }
      fire(event: Event) {
        this.dispatchEvent(event);
        const handler = (this as unknown as Record<string, unknown>)[`on${event.type}`];
        if (typeof handler === "function") handler.call(this, event);
      }
    }
    w.__harnessEventSourceDeliver = (id, m) => {
      const source = sources.get(id);
      if (!source) return;
      if (m.type === "open") {
        source.readyState = 1;
        source.fire(new Event("open"));
      } else if (m.type === "message") {
        source.fire(new MessageEvent(m.event, { data: m.data, origin: w.location.origin }));
      } else if (m.type === "end") {
        source.readyState = 0;
        source.fire(new Event("error"));
        setTimeout(() => {
          if (source.readyState !== 2) source.connect();
        }, m.retry);
      } else {
        source.readyState = 2;
        sources.delete(id);
        source.fire(new Event("error"));
      }
    };
    w.EventSource = HarnessEventSource;
  });
}
