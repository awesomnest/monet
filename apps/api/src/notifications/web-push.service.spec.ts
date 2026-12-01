import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VapidKeysService } from './vapid-keys.service.js';
import { WebPushService } from './web-push.service.js';

const { sendNotificationMock } = vi.hoisted(() => ({
  sendNotificationMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('web-push', () => ({
  sendNotification: sendNotificationMock,
}));

describe('WebPushService', () => {
  const getKeys = vi.fn<() => Promise<{ publicKey: string; privateKey: string; subject: string }>>();
  const vapid = { getKeys } as unknown as VapidKeysService;
  const target = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/test',
    p256dh: 'p256dh-key',
    auth: 'auth-key',
  };
  const payload = {
    title: 'MONET · Test',
    body: 'Hello',
    url: '/notifications',
    tag: 'test',
    badgeCount: 1,
  };

  beforeEach(() => {
    sendNotificationMock.mockReset();
    getKeys.mockResolvedValue({
      publicKey: 'pub-key',
      privateKey: 'priv-key',
      subject: 'mailto:admin@monet.local',
    });
  });

  it('returns sent when web-push succeeds', async () => {
    sendNotificationMock.mockResolvedValueOnce({});
    const service = new WebPushService(vapid);

    await expect(service.send(target, payload)).resolves.toBe('sent');
    expect(sendNotificationMock).toHaveBeenCalledTimes(1);
  });

  it('returns gone on HTTP 404 or 410 so stale subscriptions are pruned', async () => {
    sendNotificationMock.mockRejectedValueOnce({ statusCode: 410 });
    const service = new WebPushService(vapid);
    await expect(service.send(target, payload)).resolves.toBe('gone');

    sendNotificationMock.mockRejectedValueOnce({ statusCode: 404 });
    await expect(service.send(target, payload)).resolves.toBe('gone');
  });

  it('returns failed on network or 5xx errors without throwing', async () => {
    sendNotificationMock.mockRejectedValueOnce({ statusCode: 503 });
    const service = new WebPushService(vapid);
    await expect(service.send(target, payload)).resolves.toBe('failed');
  });
});
