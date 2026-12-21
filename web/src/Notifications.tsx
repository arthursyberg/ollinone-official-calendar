import { useEffect, useState } from "react";
import { api, type Device, type NotificationPreferences } from "./api.ts";
import { formatDate, formatTime } from "./dates.ts";
import { t } from "./i18n.ts";

/**
 * The Settings dialog's Notifications section: turn on reminders on this
 * device (a Web Push subscription with Calendar's VAPID key, handled by
 * web/public/sw.js), and see and remove the devices that get them.
 * Changes take effect at once, not with the dialog's Save.
 */
export function NotificationSettings() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [publicKey, setPublicKey] = useState("");
  const [mine, setMine] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  async function load() {
    const found = await api.devices();
    setDevices(found.devices);
    setPublicKey(found.publicKey);
    setMine(supported ? ((await (await registration())?.pushManager.getSubscription())?.endpoint ?? null) : null);
  }

  useEffect(() => {
    load().catch(() => setDevices([]));
  }, []);

  async function enable() {
    setBusy(true);
    setStatus(null);
    try {
      if ((await Notification.requestPermission()) !== "granted") {
        setStatus(t("notifications.blocked"));
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const subscription =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64url(publicKey) }));
      await api.addDevice(subscription.toJSON(), deviceName());
      await load();
      setStatus(t("notifications.enabled"));
    } catch {
      setStatus(t("notifications.enableFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function remove(device: Device) {
    setBusy(true);
    setStatus(null);
    try {
      await api.removeDevice(device.id);
      if (device.endpoint === mine) await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
      await load();
    } catch {
      setStatus(t("notifications.removeFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (devices === null) return null;
  const registered = mine !== null && devices.some((d) => d.endpoint === mine);
  return (
    <fieldset className="notifications">
      <legend>{t("notifications.label")}</legend>
      {supported ? (
        !registered && (
          <button type="button" onClick={enable} disabled={busy || !publicKey}>
            {t("notifications.enable")}
          </button>
        )
      ) : (
        <p className="hint">{t("notifications.unsupported")}</p>
      )}
      {devices.length === 0 ? (
        <p className="hint">{t("notifications.none")}</p>
      ) : (
        <ul className="devices" aria-label={t("notifications.devices")}>
          {devices.map((device) => (
            <li key={device.id}>
              <span>
                {device.endpoint === mine ? t("notifications.thisDevice", { name: device.name }) : device.name}
                <br />
                <small className="hint">
                  {device.lastUsedAt
                    ? t("notifications.lastReminded", {
                        when: `${formatDate(new Date(device.lastUsedAt), { day: "numeric", month: "short" })} ${formatTime(new Date(device.lastUsedAt))}`,
                      })
                    : t("notifications.added", { when: formatDate(new Date(device.createdAt), { day: "numeric", month: "short" }) })}
                </small>
              </span>
              <button type="button" aria-label={t("notifications.removeDevice", { name: device.name })} onClick={() => remove(device)} disabled={busy}>
                {t("notifications.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {status && (
        <p className="hint" role="status">
          {status}
        </p>
      )}
    </fieldset>
  );
}

const KINDS = ["reminders", "invitations", "changes", "answers"] as const;

/**
 * The Settings dialog's choice of which notifications the User gets
 * (`/api/notification-preferences`); each box saves at once.
 */
export function NotificationPreferenceSettings() {
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.notificationPreferences().then(setPreferences, () => setFailed(true));
  }, []);

  async function change(kind: (typeof KINDS)[number], on: boolean) {
    setFailed(false);
    setPreferences((p) => p && { ...p, [kind]: on });
    try {
      setPreferences(await api.updateNotificationPreferences({ [kind]: on }));
    } catch {
      setPreferences((p) => p && { ...p, [kind]: !on });
      setFailed(true);
    }
  }

  if (preferences === null) return null;
  return (
    <fieldset className="notifications">
      <legend>{t("notifications.kinds")}</legend>
      {KINDS.map((kind) => (
        <label key={kind} className="inline">
          <input type="checkbox" checked={preferences[kind]} onChange={(e) => change(kind, e.target.checked)} />
          {t(`notifications.kind.${kind}`)}
        </label>
      ))}
      {failed && (
        <p className="error" role="alert">
          {t("notifications.saveFailed")}
        </p>
      )}
    </fieldset>
  );
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  return navigator.serviceWorker.getRegistration();
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** "Firefox on Linux", from the browser's user agent. */
function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}
