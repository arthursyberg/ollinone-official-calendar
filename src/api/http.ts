import type { Context } from "hono";

/** What every router answers for something the User can't see (never 403 for those). */
export const NOT_FOUND = { error: "not_found" } as const;
/** What every router answers for something the User sees but may not do. */
export const FORBIDDEN = { error: "forbidden" } as const;

/** The domain modules' common refusals. */
export type Refusal = "not-found" | "forbidden";

/** True when a domain module's result is a refusal (narrowing the rest). */
export function isRefusal(result: unknown): result is Refusal {
  return result === "not-found" || result === "forbidden";
}

/**
 * The response for a refusal: 404 `not_found` or 403 `forbidden`. Use as
 * `if (isRefusal(result)) return refuse(c, result);`.
 */
export function refuse(c: Context, refusal: Refusal) {
  return refusal === "not-found" ? c.json(NOT_FOUND, 404) : c.json(FORBIDDEN, 403);
}

/**
 * The request's JSON body, or undefined. Only `application/json` is read,
 * which a cross-site form can't send without a CORS preflight: every
 * mutating API route reads its body through this.
 */
export async function jsonBody(c: Context): Promise<unknown> {
  if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json")) return undefined;
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

/** A plain JSON object (not null, not an array). */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
