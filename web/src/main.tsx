import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, type Boot } from "./App.tsx";
import { features } from "./features.ts";
import { t } from "./i18n.ts";
import { applyTheme, savedTheme } from "./theme.ts";
import "./styles.css";
import "./phone.css";

// The server puts the signed-in User into the page (src/web-app.ts).
const boot = JSON.parse(document.getElementById("boot")?.textContent ?? "null") as Boot;
features.mail = Boolean(boot.mail);

// The service worker (web/public/sw.js) makes Calendar installable and
// readable offline.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

// Before the first paint, so a chosen theme doesn't flash.
applyTheme(savedTheme());
document.title = t("app.title");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App boot={boot} />
  </StrictMode>,
);
