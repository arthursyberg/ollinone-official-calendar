// Calendar's service worker: keeps a copy of the app shell and of the API
// answers the User has seen (recently viewed ranges, calendars, settings)
// so Calendar can be read offline. Served at /sw.js (src/web-app.ts).
//
// The copy holds the User's data, so it is wiped whenever the session
// ends: before and after any request to /auth/ (sign-in, sign-out), and whenever
// Calendar answers "sign in required" (401 from the API, or a redirect to
// sign-in for the page), which is how a session ended by the Hub (a
// Restricted or deleted User) shows.

// v2: events carry organizer, guests and guest permissions (#14).
// v3: view settings carry shareFreeBusy (#15).
// v4: events carry emailGuests (#18).
const VERSION = "v4";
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
    event.respondWith(auth(request));
    return;
  }
  // The live updates stream never ends: pass it straight through, uncached.
  if (url.pathname === "/api/updates") return;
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

/**
 * Bumped by every wipe: an answer fetched before a wipe (a refetch still in
 * flight at sign-out, say) is never kept after it.
 */
let generation = 0;

/** Deletes every copy this worker keeps. */
async function wipe() {
  generation++;
  for (const name of await caches.keys()) await caches.delete(name);
}

/**
 * Sign-in and sign-out pass through here so the copy is wiped both before
 * the request leaves and after Calendar has answered it. The session ends
 * only when Calendar handles the sign-out, so an API call made in between
 * (a live-updates refetch, another tab) still succeeds; the second wipe
 * bumps `generation` again, so none of those answers is kept.
 */
async function auth(request) {
  await wipe();
  try {
    return await fetch(request);
  } finally {
    await wipe();
  }
}

/** "Sign in required": the session has ended. */
function sessionEnded(response) {
  return response.status === 401 || response.type === "opaqueredirect";
}

/** The page (`/`): from the network, the last copy when offline. */
async function page(request) {
  const started = generation;
  let response;
  try {
    response = await fetch(request);
  } catch {
    const copy = await caches.match("/", { cacheName: SHELL_CACHE });
    return copy ?? Response.error();
  }
  if (sessionEnded(response)) await wipe();
  else await keepShell(response.clone(), started);
  return response;
}

/** Keeps a copy of the shell, only if it is one (a signed-in User's app). */
async function keepShell(response, started) {
  if (response.status !== 200 || response.redirected) return;
  const html = await response.text();
  if (!html.includes('<script id="boot"')) return;
  const cache = await caches.open(SHELL_CACHE);
  if (started !== generation) return;
  await cache.put("/", new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }));
  // The shell's own files, so it can start offline.
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(files.map(async (path) => (await cache.match(path)) ?? cache.add(path).catch(() => {})));
}

/** API calls: from the network; GETs fall back to the last answer seen when offline. */
async function api(request) {
  const started = generation;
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
    await keepData(request, response.clone(), started);
  }
  return response;
}

async function keepData(request, response, started) {
  const cache = await caches.open(DATA_CACHE);
  if (started !== generation) return;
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
    const started = generation;
    await keepShell(await fetch("/", { credentials: "same-origin", redirect: "manual" }), started);
  } catch {
    // Offline or signed out: the shell is kept at the next visit.
  }
}

// Web Push (src/notifications.ts on the server): a reminder that came due,
// `{ type: "reminder", title, body, url, tag, ... }`, shown as a system
// notification even when no Calendar page is open. A click opens (or
// focuses) Calendar on the event's day.
self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // Not JSON: show something generic rather than nothing.
  }
  event.waitUntil(
    self.registration.showNotification(message.title || "Calendar", {
      body: message.body || "",
      tag: message.tag,
      icon: "/icons/icon-192.png",
      data: { url: message.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  // Only ever open Calendar itself.
  const url = target.origin === self.location.origin ? target.href : `${self.location.origin}/`;
  event.waitUntil(
    (async () => {
      for (const client of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          await client.focus();
          if ("navigate" in client) await client.navigate(url).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

// The push service replaced this browser's subscription: register the new
// one in the old one's place (the server knows devices by endpoint).
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription?.options;
      const subscription = event.newSubscription ?? (options ? await self.registration.pushManager.subscribe(options) : null);
      if (!subscription) return;
      let name = "Browser";
      if (event.oldSubscription) {
        const { devices } = await (await fetch("/api/devices", { credentials: "same-origin" })).json();
        const old = devices.find((d) => d.endpoint === event.oldSubscription.endpoint);
        if (old) {
          name = old.name;
          await fetch(`/api/devices/${old.id}`, { method: "DELETE", credentials: "same-origin" });
        }
      }
      await fetch("/api/devices", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...subscription.toJSON(), name }),
      });
    })().catch(() => {}),
  );
});
