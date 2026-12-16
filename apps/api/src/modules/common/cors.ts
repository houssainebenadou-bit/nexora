/**
 * Allowed browser origins, from CORS_ORIGIN (comma-separated).
 * Defaults to the local web app only — never reflect any origin.
 * Used both for CORS (with credentials) and for the Origin check on
 * cookie-authenticated POSTs (refresh / logout).
 */
export function corsOrigins(): string[] {
  return (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function isOriginAllowed(origin: string | undefined): boolean {
  // Cookie-authenticated POSTs (refresh/logout) REQUIRE an Origin
  // header from the allow-list: browsers always send one on POST
  // fetch, and a missing Origin is exactly what a CSRF form post
  // from an opaque origin (or a stripped header) can look like.
  // Non-browser clients must send a matching Origin header too.
  if (!origin) return false;
  return corsOrigins().includes(origin);
}
