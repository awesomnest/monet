import { describe, expect, it } from 'vitest';
import { isAllowedPushEndpoint } from './push-endpoint.js';

describe('isAllowedPushEndpoint', () => {
  it('accepts HTTPS endpoints of known browser push services', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isAllowedPushEndpoint('https://android.googleapis.com/gcm/send/abc123')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/token')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/QABC123')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=xyz')).toBe(true);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:443/fcm/send/abc123')).toBe(true);
  });

  it('rejects non-HTTPS, credentials, non-443 ports, LAN hosts, and spoofed suffixes', () => {
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://127.0.0.1/push')).toBe(false);
    expect(isAllowedPushEndpoint('https://localhost/push')).toBe(false);
    expect(isAllowedPushEndpoint('https://192.168.1.10/push')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil-fcm.googleapis.com/push')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.example/push')).toBe(false);
    expect(isAllowedPushEndpoint('not-a-url')).toBe(false);
    expect(isAllowedPushEndpoint('')).toBe(false);
  });
});
