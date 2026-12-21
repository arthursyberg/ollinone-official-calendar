/**
 * A minimal browser: keeps cookies per origin and follows redirects, so a
 * test can walk through sign-in the way a person would.
 *
 * Calendar is served at its public address (`config.appUrl`, e.g.
 * `https://calendar.hub.test`) but listens on a local port; `aliases` maps
 * public origins to where they really listen. URLs the browser reports are
 * always the public ones.
 */
export interface Page {
  status: number;
  /** The public URL of the page, after any redirects. */
  url: string;
  headers: Headers;
  body: string;
  /** Every URL visited on the way, starting with the first request. */
  redirects: string[];
}

interface Cookie {
  value: string;
  expiresAt: number;
}

export class Browser {
  #aliases: Map<string, string>;
  #cookies = new Map<string, Map<string, Cookie>>();
  /** Calendar's public address, for a browser made by `calendar.browser()` (see `api` in `people.ts`). */
  readonly appUrl: string | undefined;
  /** Sent as `Accept-Language` with every request when set (the person's browser language). */
  language: string | undefined;

  constructor(aliases: Record<string, string> = {}, appUrl?: string) {
    this.#aliases = new Map(Object.entries(aliases));
    this.appUrl = appUrl;
  }

  /** GETs `url` and follows redirects. */
  get(url: string, options: { follow?: boolean; headers?: Record<string, string> } = {}): Promise<Page> {
    return this.#navigate(url, { method: "GET", headers: options.headers }, options.follow ?? true);
  }

  /** POSTs a form to `url` and follows redirects. */
  post(url: string, form: Record<string, string> = {}, options: { follow?: boolean; headers?: Record<string, string> } = {}): Promise<Page> {
    return this.#navigate(
      url,
      {
        method: "POST",
        headers: { ...options.headers, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      },
      options.follow ?? true,
    );
  }

  /**
   * Calls a JSON API the way the browser app does (`fetch` with the
   * browser's cookies, a JSON body if given, no redirects followed).
   */
  json(method: string, url: string, body?: unknown): Promise<Page> {
    return this.#navigate(
      url,
      {
        method,
        headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      false,
    );
  }

  /**
   * Opens a Server-Sent Events stream the way `EventSource` does (GET,
   * `accept: text/event-stream`, the browser's cookies). Unlike
   * `EventSource` it never reconnects: a test sees the stream end.
   */
  async events(url: string): Promise<EventStream> {
    const current = new URL(url);
    const abort = new AbortController();
    const res = await fetch(this.#real(current), {
      headers: { accept: "text/event-stream", cookie: this.#cookieHeader(current.origin) },
      signal: abort.signal,
    });
    this.#store(current.origin, res.headers.getSetCookie());
    return new EventStream(res, abort);
  }

  /** The value of a cookie this browser holds for `origin`, if any. */
  cookie(origin: string, name: string): string | undefined {
    const cookie = this.#cookies.get(new URL(origin).origin)?.get(name);
    return cookie && cookie.expiresAt > Date.now() ? cookie.value : undefined;
  }

  async #navigate(
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string },
    follow: boolean,
  ): Promise<Page> {
    const redirects: string[] = [];
    let current = new URL(url);
    let request = init;
    for (let hop = 0; hop < 20; hop++) {
      redirects.push(current.toString());
      const res = await fetch(this.#real(current), {
        method: request.method,
        headers: { ...(this.language ? { "accept-language": this.language } : {}), ...request.headers, cookie: this.#cookieHeader(current.origin) },
        body: request.body,
        redirect: "manual",
      });
      this.#store(current.origin, res.headers.getSetCookie());
      const location = res.headers.get("location");
      if (!follow || res.status < 300 || res.status >= 400 || !location) {
        return { status: res.status, url: current.toString(), headers: res.headers, body: await res.text(), redirects };
      }
      await res.body?.cancel();
      current = new URL(location, current);
      if (res.status !== 307 && res.status !== 308) request = { method: "GET" };
    }
    throw new Error(`too many redirects from ${url}`);
  }

  #real(url: URL): string {
    const target = this.#aliases.get(url.origin);
    return target ? `${target}${url.pathname}${url.search}` : url.toString();
  }

  #cookieHeader(origin: string): string {
    const now = Date.now();
    return [...(this.#cookies.get(origin) ?? [])]
      .filter(([, c]) => c.expiresAt > now)
      .map(([name, c]) => `${name}=${c.value}`)
      .join("; ");
  }

  #store(origin: string, setCookies: string[]) {
    for (const header of setCookies) {
      const [pair, ...attributes] = header.split(";").map((s) => s.trim());
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      let expiresAt = Number.POSITIVE_INFINITY;
      for (const attribute of attributes) {
        const [key, val = ""] = attribute.split("=");
        if (key!.toLowerCase() === "max-age") expiresAt = Date.now() + Number(val) * 1000;
        if (key!.toLowerCase() === "expires" && expiresAt === Number.POSITIVE_INFINITY) expiresAt = Date.parse(val);
      }
      const jar = this.#cookies.get(origin) ?? new Map<string, Cookie>();
      this.#cookies.set(origin, jar);
      if (expiresAt <= Date.now()) jar.delete(name);
      else jar.set(name, { value, expiresAt });
    }
  }
}

/** One Server-Sent Event: its `event` name (default "message") and `data`. */
export interface ServerSentEvent {
  event: string;
  data: string;
}

/**
 * A Server-Sent Events stream as a test reads it: wait for the next event,
 * check that none comes, or see the stream end.
 */
export class EventStream {
  readonly status: number;
  readonly headers: Headers;
  #abort: AbortController;
  #queue: ServerSentEvent[] = [];
  #waiters: (() => void)[] = [];
  #ended = false;
  #refusedBody = "";
  /** Resolves when the server ends the stream (or the test closes it). */
  readonly ended: Promise<void>;

  constructor(res: Response, abort: AbortController) {
    this.status = res.status;
    this.headers = res.headers;
    this.#abort = abort;
    this.ended = this.#read(res).finally(() => {
      this.#ended = true;
      this.#wake();
    });
  }

  /** The body of a stream that was refused (not 200). */
  async body(): Promise<string> {
    await this.ended;
    return this.#refusedBody;
  }

  /** The next event, or null if the stream ends or `timeoutMs` passes first. */
  async next(timeoutMs = 5000): Promise<ServerSentEvent | null> {
    const deadline = Date.now() + timeoutMs;
    while (this.#queue.length === 0 && !this.#ended && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, deadline - Date.now());
        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return this.#queue.shift() ?? null;
  }

  /** The next event named `event`, skipping others; null if none comes within `timeoutMs`. */
  async nextOf(event: string, timeoutMs = 5000): Promise<ServerSentEvent | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const e = await this.next(Math.max(0, deadline - Date.now()));
      if (e === null || e.event === event) return e;
    }
  }

  /** Every event that arrives within `ms`. */
  async collect(ms: number): Promise<ServerSentEvent[]> {
    const deadline = Date.now() + ms;
    const seen: ServerSentEvent[] = [];
    for (;;) {
      const e = await this.next(Math.max(0, deadline - Date.now()));
      if (e === null) return seen;
      seen.push(e);
    }
  }

  close(): void {
    this.#abort.abort();
  }

  #wake() {
    for (const wake of this.#waiters.splice(0)) wake();
  }

  async #read(res: Response) {
    if (res.status !== 200 || !res.body) {
      this.#refusedBody = await res.text().catch(() => "");
      return;
    }
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true });
        let match: RegExpExecArray | null;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const event = parseEvent(buffer.slice(0, match.index));
          buffer = buffer.slice(match.index + match[0].length);
          if (event) {
            this.#queue.push(event);
            this.#wake();
          }
        }
      }
    } catch {
      // Closed by the test, or the connection dropped: either way it ended.
    }
  }
}

function parseEvent(block: string): ServerSentEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }
  // A block of only comments or `retry:` dispatches nothing.
  return data.length === 0 ? null : { event, data: data.join("\n") };
}
