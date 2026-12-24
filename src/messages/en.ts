/**
 * The English catalog of everything Calendar's server writes for people:
 * the server-rendered pages (see `src/i18n.ts`). `{name}`
 * placeholders are filled by `t`. Dates and times are formatted for the
 * reader before they go in.
 */
export const en = {
  // Shared
  "common.calendar": "Calendar",

  // Sign-in and sign-out pages (src/pages.ts)
  "pages.signedInAs": "Signed in as",
  "pages.signInAgain": "Sign in again",
  "pages.signInFailedTitle": "Sign-in didn't work",
  "pages.signInFailedText": "Your Hub didn't complete the sign-in. Please try again.",
  "pages.hubUnavailableTitle": "Can't reach your Hub",
  "pages.hubUnavailableText": "Calendar needs your Hub to sign you in. Please try again in a moment.",
  "pages.startingTitle": "Calendar is starting",
  "pages.startingText": "Calendar is getting ready. Please try again in a moment.",
} as const;

export type MessageKey = keyof typeof en;
