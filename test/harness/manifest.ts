import { readFileSync } from "node:fs";
import { parse } from "yaml";

/**
 * Calendar's App Package manifest, read the way the Hub reads it, so the
 * stand-in Hub calls the paths the package actually declares.
 */
export interface Manifest {
  id: string;
  web: { address: string; port: number; healthCheck: string };
  oidc: { redirectPaths: string[] };
  notices: { endpoint: string };
}

export const manifest: Manifest = parse(
  readFileSync(new URL("../../apps/calendar/ollinone.yaml", import.meta.url), "utf8"),
);
