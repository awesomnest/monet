import { Injectable, Logger } from '@nestjs/common';
import { sendNotification } from 'web-push';
import { VapidKeysService } from './vapid-keys.service.js';

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  badgeCount?: number;
}

export type PushSendOutcome = 'sent' | 'gone' | 'failed';

@Injectable()
export class WebPushService {
  private readonly logger = new Logger(WebPushService.name);

  constructor(private readonly vapid: VapidKeysService) {}

  async send(target: PushTarget, payload: PushPayload): Promise<PushSendOutcome> {
    try {
      const keys = await this.vapid.getKeys();
      await sendNotification(
        {
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        JSON.stringify(payload),
        {
          TTL: 12 * 60 * 60,
          timeout: 10_000,
          vapidDetails: {
            subject: keys.subject,
            publicKey: keys.publicKey,
            privateKey: keys.privateKey,
          },
        },
      );
      return 'sent';
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? Number((error as { statusCode?: unknown }).statusCode)
          : undefined;
      if (statusCode === 404 || statusCode === 410) {
        return 'gone';
      }
      this.logger.warn(`Web Push delivery skipped or failed (status=${statusCode ?? 'network'}).`);
      return 'failed';
    }
  }
}
