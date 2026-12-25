/**
 * Light or dark. By default Calendar follows the device's setting
 * (`prefers-color-scheme`, in styles.css); the User can pick one instead
 * in Settings. The choice is kept on this device (localStorage), like the
 * device setting it overrides, and shows as `data-theme` on `<html>`.
 */
export type Theme = "system" | "light" | "dark";

const KEY = "calendar.theme";

export function savedTheme(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
}

export function saveTheme(theme: Theme): void {
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // Storage blocked: it still applies until the page reloads.
  }
  applyTheme(theme);
}
