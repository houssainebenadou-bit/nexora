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
  if (!origin) return true; // non-browser clients send no Origin
  return corsOrigins().includes(origin);
}
