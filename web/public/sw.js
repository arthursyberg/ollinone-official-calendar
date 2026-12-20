// Calendar's service worker: keeps a copy of the app shell and of the API
// answers the User has seen (recently viewed ranges, calendars, settings)
// so Calendar can be read offline. Served at /sw.js (src/web-app.ts).
//
// The copy holds the User's data, so it is wiped whenever the session
// ends: on any navigation to /auth/ (sign-in, sign-out), and whenever
// Calendar answers "sign in required" (401 from the API, or a redirect to
// sign-in for the page), which is how a session ended by the Hub (a
// Restricted or deleted User) shows.

const VERSION = "v1";
const SHELL_CACHE = `calendar-shell-${VERSION}`;
const DATA_CACHE = `calendar-data-${VERSION}`;
/** How many API answers to keep; the oldest go first. */
const MAX_DATA = 100;
/** Marks an API answer given offline, from the copy or a 503 without one (web/src/api.ts reads it). */
const OFFLINE_HEADER = "x-calendar-offline";

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell().finally(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== SHELL_CACHE && name !== DATA_CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/auth/")) {
    // Signing in or out: whoever comes next must not see this copy.
    event.waitUntil(wipe());
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(api(request));
    return;
  }
  if (request.method !== "GET") return;
  if (request.mode === "navigate" && url.pathname === "/") {
    event.respondWith(page(request));
    return;
  }
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(file(request));
  }
});

/** Deletes every copy this worker keeps. */
async function wipe() {
  for (const name of await caches.keys()) await caches.delete(name);
}

/** "Sign in required": the session has ended. */
function sessionEnded(response) {
  return response.status === 401 || response.type === "opaqueredirect";
}

/** The page (`/`): from the network, the last copy when offline. */
async function page(request) {
  let response;
  try {
    response = await fetch(request);
  } catch {
    const copy = await caches.match("/", { cacheName: SHELL_CACHE });
    return copy ?? Response.error();
  }
  if (sessionEnded(response)) await wipe();
  else await keepShell(response.clone());
  return response;
}

/** Keeps a copy of the shell, only if it is one (a signed-in User's app). */
async function keepShell(response) {
  if (response.status !== 200 || response.redirected) return;
  const html = await response.text();
  if (!html.includes('<script id="boot"')) return;
  const cache = await caches.open(SHELL_CACHE);
  await cache.put("/", new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }));
  // The shell's own files, so it can start offline.
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(files.map(async (path) => (await cache.match(path)) ?? cache.add(path).catch(() => {})));
}

/** API calls: from the network; GETs fall back to the last answer seen when offline. */
async function api(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    if (request.method !== "GET") throw error;
    const copy = await caches.match(request, { cacheName: DATA_CACHE });
    if (!copy) return Response.json({ error: "offline" }, { status: 503, headers: { [OFFLINE_HEADER]: "1" } });
    const headers = new Headers(copy.headers);
    headers.set(OFFLINE_HEADER, "1");
    return new Response(copy.body, { status: copy.status, headers });
  }
  if (sessionEnded(response)) {
    await wipe();
  } else if (request.method === "GET" && response.status === 200) {
    await keepData(request, response.clone());
  }
  return response;
}

async function keepData(request, response) {
  const cache = await caches.open(DATA_CACHE);
  // Delete first so the newest answer moves to the end of the list.
  await cache.delete(request);
  await cache.put(request, response);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_DATA)).map((key) => cache.delete(key)));
}

/** Built files (content-hashed), icons and the manifest: the copy first. */
async function file(request) {
  const cache = await caches.open(SHELL_CACHE);
  const copy = await cache.match(request);
  if (copy) {
    if (!new URL(request.url).pathname.startsWith("/assets/")) {
      // Not content-hashed: refresh the copy in the background.
      fetch(request)
        .then((fresh) => fresh.ok && cache.put(request, fresh))
        .catch(() => {});
    }
    return copy;
  }
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

/** At install, keeps the shell if a User is signed in, so the first visit already works offline. */
async function precacheShell() {
  try {
    await keepShell(await fetch("/", { credentials: "same-origin", redirect: "manual" }));
  } catch {
    // Offline or signed out: the shell is kept at the next visit.
  }
}
