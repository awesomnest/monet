/**
 * Web Push endpoints are supplied by the browser, but the API is the one that POSTs to them.
 * Accepting any URL would let a signed-in user make MONET call hosts on the home LAN (SSRF),
 * so only HTTPS endpoints of the public browser push services are accepted.
 */
const ALLOWED_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com', // Chrome, Edge on Android, Samsung Internet, Opera, Brave
  'android.googleapis.com', // legacy Chrome endpoints
  'push.services.mozilla.com', // Firefox (updates.push.services.mozilla.com)
  'push.apple.com', // Safari on macOS / iOS 16.4+ (web.push.apple.com)
  'notify.windows.com', // Edge on Windows (WNS)
] as const;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
