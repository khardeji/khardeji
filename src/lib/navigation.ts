/** Only same-site paths are allowed (blocks `//evil.com`, `/\evil.com` and absolute URLs). */
export function isInternalPath(path: unknown): path is string {
  return typeof path === "string" && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");
}

/**
 * Safe same-site href for `navigate({ href })`.
 * Stored links such as `/tableau-de-bord?tab=offers` must go through `href`, never `to`:
 * the router treats `to` as a route path, so a query string in it 404s until a full reload.
 */
export function safeRedirect(path: unknown, fallback = "/"): string {
  return isInternalPath(path) ? path : fallback;
}
