import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "hono";
import type { User } from "./sessions.ts";

// Same relative path from src/ and from the built dist/.
const WEB_DIST = fileURLToPath(new URL("../web/dist", import.meta.url));
const BOOT_MARKER = "<!--calendar:boot-->";

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

/** The PWA's files at the root (from web/public/), served without a session and checked for updates each time. */
const PWA_FILES = new Set(["/sw.js", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"]);

/** What the server tells the browser app at load, in `<script id="boot">`. */
export interface Boot {
  user: User;
  /** Whether the Admin set up mail (SMTP): inviting guests outside the Hub by email is hidden otherwise. */
  mail: boolean;
}

/**
 * The browser app (React SPA, built from web/ into web/dist/ by
 * `npm run build` or the test setup).
 */
export interface WebApp {
  /** The app shell for a signed-in User, with their boot data; null if the app isn't built. */
  shell(boot: Boot): Promise<string | null>;
  /** Serves a built file under `/assets/` (content-hashed, so cached forever). */
  asset(c: Context): Promise<Response>;
  /** Serves the service worker, the manifest or an icon (`PWA_FILES`); they hold no data. */
  pwaFile(c: Context): Promise<Response>;
}

export function createWebApp(): WebApp {
  let template: Promise<string | null> | undefined;

  return {
    async shell(boot) {
      template ??= readFile(join(WEB_DIST, "index.html"), "utf8").catch(() => null);
      const html = await template;
      if (html === null) {
        template = undefined; // try again next time (e.g. built after start)
        return null;
      }
      // `<` escaped so no value can close the script element.
      const json = JSON.stringify(boot).replace(/</g, "\\u003c");
      return html.replace(BOOT_MARKER, `<script id="boot" type="application/json">${json}</script>`);
    },

    async asset(c) {
      const path = normalize(c.req.path).replace(/^(\.\.[/\\])+/, "");
      if (!path.startsWith("/assets/") || path.includes("..")) return c.notFound();
      try {
        const body = await readFile(join(WEB_DIST, path));
        return c.body(body, 200, {
          "content-type": TYPES[extname(path)] ?? "application/octet-stream",
          "cache-control": "public, max-age=31536000, immutable",
        });
      } catch {
        return c.notFound();
      }
    },

    async pwaFile(c) {
      if (!PWA_FILES.has(c.req.path)) return c.notFound();
      try {
        const body = await readFile(join(WEB_DIST, c.req.path));
        return c.body(body, 200, {
          "content-type": TYPES[extname(c.req.path)] ?? "application/octet-stream",
          "cache-control": "no-cache",
        });
      } catch {
        return c.notFound();
      }
    },
  };
}
