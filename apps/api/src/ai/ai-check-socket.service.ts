import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { WebSocket, WebSocketServer } from 'ws';
import { AppConfig } from '../config/app-config.js';
import type { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { AiCheckRealtimeService } from './ai-check-realtime.service.js';

export const AI_CHECK_WS_PATH = '/api/v1/inbox/ai-check/ws';

const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const BROADCAST_COALESCE_MS = 25;

interface ClientSession {
  userId: string | null;
  alive: boolean;
  authTimer?: NodeJS.Timeout;
  queue: Promise<void>;
}

interface HttpServerLike {
  on(event: 'upgrade', listener: (request: IncomingMessage, socket: Socket, head: Buffer) => void): unknown;
  off(event: 'upgrade', listener: (request: IncomingMessage, socket: Socket, head: Buffer) => void): unknown;
}

@Injectable()
export class AiCheckSocketService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  private readonly clients = new Map<WebSocket, ClientSession>();
  private server?: HttpServerLike;
  private unsubscribe?: () => void;
  private heartbeatTimer?: NodeJS.Timeout;
  private broadcastTimer?: NodeJS.Timeout;
  private closing = false;

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly config: AppConfig,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly realtime: AiCheckRealtimeService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.httpAdapterHost.httpAdapter?.getHttpServer() as HttpServerLike | undefined;
    if (!server?.on) return;

    this.server = server;
    server.on('upgrade', this.onUpgrade);
    this.wss.on('connection', this.onConnection);
    this.unsubscribe = this.realtime.subscribe(() => this.scheduleBroadcast());
    this.heartbeatTimer = setInterval(() => this.checkHeartbeats(), HEARTBEAT_INTERVAL_MS).unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.broadcastTimer);
    this.unsubscribe?.();
    this.server?.off('upgrade', this.onUpgrade);

    for (const [ws, session] of this.clients) {
      clearTimeout(session.authTimer);
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        ws.terminate();
      }
    }
    this.clients.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private readonly onUpgrade = (request: IncomingMessage, socket: Socket, head: Buffer): void => {
    if (this.closing) {
      socket.destroy();
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== AI_CHECK_WS_PATH) return;

    const origin = request.headers.origin;
    if (origin && origin !== this.config.get('WEB_ORIGIN')) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.wss.emit('connection', ws, request);
    });
  };

  private readonly onConnection = (ws: WebSocket): void => {
    if (this.closing) {
      ws.close(1001, 'Server shutting down');
      return;
    }

    const session: ClientSession = {
      userId: null,
      alive: true,
      queue: Promise.resolve(),
    };
    session.authTimer = setTimeout(() => {
      if (!session.userId) {
        ws.close(4401, 'Authentication required');
      }
    }, AUTH_TIMEOUT_MS).unref();

    this.clients.set(ws, session);

    ws.on('pong', () => {
      session.alive = true;
    });

    ws.on('message', (data) => {
      session.queue = session.queue
        .then(() => this.handleMessage(ws, session, data))
        .catch(() => undefined);
    });

    ws.on('close', () => {
      clearTimeout(session.authTimer);
      this.clients.delete(ws);
    });

    ws.on('error', () => {
      clearTimeout(session.authTimer);
      this.clients.delete(ws);
    });
  };

  private async handleMessage(ws: WebSocket, session: ClientSession, raw: WebSocket.RawData): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) return;
    let payload: unknown;
    try {
      const text = typeof raw === 'string'
        ? raw
        : Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : Buffer.from(raw).toString('utf8');
      payload = JSON.parse(text);
    } catch {
      ws.close(4400, 'Invalid message');
      return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      ws.close(4400, 'Invalid message');
      return;
    }

    const message = payload as Record<string, unknown>;
    if (message.type === 'ping') {
      if (session.userId) this.sendJson(ws, { type: 'pong' });
      return;
    }
    if (message.type !== 'auth' || typeof message.token !== 'string' || !message.token.trim()) {
      ws.close(session.userId ? 4400 : 4401, 'Authentication required');
      return;
    }

    const userId = await this.authenticateToken(message.token);
    if (!userId) {
      ws.close(4401, 'Unauthorized');
      return;
    }

    const firstAuth = session.userId === null;
    session.userId = userId;
    clearTimeout(session.authTimer);
    session.authTimer = undefined;

    if (firstAuth && ws.readyState === WebSocket.OPEN) {
      this.sendJson(ws, { type: 'auth_ok' });
      await this.sendSnapshot(ws, userId);
    }
  }

  private async authenticateToken(token: string): Promise<string | null> {
    try {
      const payload = await this.jwt.verifyAsync<{
        sub?: string;
        role?: Role;
        mcp?: boolean;
        bootstrap?: boolean;
      }>(token, { algorithms: ['HS256'] });
      if (!payload.sub || payload.mcp === true || payload.bootstrap === true) return null;
      if (payload.role !== 'ADMIN' && payload.role !== 'ADULT') return null;
      const user = await this.prisma.user.findFirst({
        where: { id: payload.sub, isActive: true, role: { in: ['ADMIN', 'ADULT'] } },
        select: { id: true },
      });
      return user?.id ?? null;
    } catch {
      return null;
    }
  }

  private scheduleBroadcast(): void {
    if (this.closing || this.broadcastTimer || !this.clients.size) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = undefined;
      void this.broadcastSnapshots();
    }, BROADCAST_COALESCE_MS).unref();
  }

  private async broadcastSnapshots(): Promise<void> {
    if (this.closing) return;
    const deliveries: Promise<void>[] = [];
    for (const [ws, session] of this.clients) {
      if (!session.userId || ws.readyState !== WebSocket.OPEN) continue;
      deliveries.push(this.sendSnapshot(ws, session.userId));
    }
    await Promise.allSettled(deliveries);
  }

  private async sendSnapshot(ws: WebSocket, userId: string): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN || this.closing) return;
    try {
      const snapshot = await this.realtime.snapshotForUser(userId);
      if (ws.readyState !== WebSocket.OPEN) return;
      this.sendJson(ws, { type: 'ai_check_snapshot', ...snapshot });
    } catch {
      // Ignore transient errors on closing sockets.
    }
  }

  private sendJson(ws: WebSocket, message: Record<string, unknown>): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(message));
  }

  private checkHeartbeats(): void {
    for (const [ws, session] of this.clients) {
      if (!session.alive) {
        clearTimeout(session.authTimer);
        this.clients.delete(ws);
        ws.terminate();
        continue;
      }
      session.alive = false;
      try {
        ws.ping();
      } catch {
        clearTimeout(session.authTimer);
        this.clients.delete(ws);
        ws.terminate();
      }
    }
  }
}
