/**
 * Which web pages may use this server (ALLOWED_ORIGINS). A browser says which site a page came from
 * (its Origin header) when it opens a WebSocket; the server takes a page from its own address, and
 * from the origins listed, and turns away any other copy of the game pointed at it.
 *
 * Only browsers send an Origin, and only browsers keep to it: a connection without one (the scripts in
 * scripts/, the MCP player) is let in, since anything that isn't a browser can claim any origin anyway.
 * This keeps other sites from using the server, not a determined person.
 */

/** ALLOWED_ORIGINS as a list: origins separated by commas (`https://a.example,http://192.168.1.5:5180`), or `*` for any. */
export const parseOrigins = (setting: string | undefined): string[] =>
  (setting ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);

/** Whether a page from `origin` may connect, when the server was reached as `host` (the Host header). */
export function originAllowed(origin: string | undefined, host: string | undefined, allowed: readonly string[]): boolean {
  if (!origin) return true;
  if (allowed.includes('*')) return true;
  let page: URL;
  try {
    page = new URL(origin);
  } catch {
    return false;
  }
  if (host && page.host === host.toLowerCase()) return true;
  return allowed.includes(page.origin);
}
