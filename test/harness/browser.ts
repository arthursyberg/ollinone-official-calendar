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

  constructor(aliases: Record<string, string> = {}) {
    this.#aliases = new Map(Object.entries(aliases));
  }

  /** GETs `url` and follows redirects. */
  get(url: string, options: { follow?: boolean; headers?: Record<string, string> } = {}): Promise<Page> {
    return this.#navigate(url, { method: "GET", headers: options.headers }, options.follow ?? true);
  }

  /** POSTs a form to `url` and follows redirects. */
  post(url: string, form: Record<string, string> = {}, options: { follow?: boolean } = {}): Promise<Page> {
    return this.#navigate(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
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
        headers: { ...request.headers, cookie: this.#cookieHeader(current.origin) },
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
