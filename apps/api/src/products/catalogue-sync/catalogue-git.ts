import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AppConfig } from '../../config/app-config.js';
import { CATALOGUE_MAX_BYTES, type Document, parseDocument } from './catalogue-document.js';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const headSchema = z.object({ object: z.object({ sha }) });
const blobSchema = z.object({ sha, encoding: z.literal('base64'), content: z.string() });
const prSchema = z.object({ html_url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }) });
const sourceError = () => new ServiceUnavailableException('CATALOGUE_SOURCE_UNAVAILABLE');

export interface CatalogueSource {
  document: Document;
  commit: string;
  git?: { repository: string; branch: string; path: string; blob: string };
}

@Injectable()
export class CatalogueGit {
  constructor(private readonly config: AppConfig) {}
  fetchFn: typeof fetch = (...args) => fetch(...args);

  status() {
    return { runtime: Boolean(this.config.get('CATALOGUE_SOURCE_URL')), canOpenPr: Boolean(this.settings()?.token) };
  }

  private settings() {
    const url = this.config.get('CATALOGUE_SOURCE_URL');
    if (!url) return null;
    const raw = new URL(url);
    if (raw.hostname !== 'raw.githubusercontent.com' || raw.search) return null;
    const segments = raw.pathname.slice(1).split('/');
    const repository = segments.slice(0, 2).join('/');
    const branch = segments[2];
    const path = segments.slice(3).join('/');
    if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !branch || !/^[A-Za-z0-9_.-]+$/.test(branch) ||
      !path || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.json$/.test(path)) return null;
    const canPush = this.config.get('CATALOGUE_GITHUB_REPO') === repository &&
      this.config.get('CATALOGUE_GITHUB_BRANCH') === branch && this.config.get('CATALOGUE_GITHUB_PATH') === path;
    return { repository, branch, path, token: canPush ? this.config.get('CATALOGUE_GITHUB_TOKEN') : '' };
  }

  private async request(url: string, init: RequestInit = {}, limit = CATALOGUE_MAX_BYTES): Promise<string> {
    try {
      const response = await this.fetchFn(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (!response.ok || !response.body) throw sourceError();
      const size = Number(response.headers.get('Content-Length') ?? '0');
      if (size > limit) {
        await response.body.cancel();
        throw sourceError();
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          await reader.cancel();
          throw sourceError();
        }
        chunks.push(value);
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    } catch {
      throw sourceError();
    }
  }

  private github(settings: { repository: string; token: string }, route: string, method = 'GET', body?: object) {
    return this.request(`https://api.github.com/repos/${settings.repository}/${route}`, {
      method,
      headers: { Accept: 'application/vnd.github+json', ...(settings.token ? { Authorization: `Bearer ${settings.token}` } : {}), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }, 3 * CATALOGUE_MAX_BYTES);
  }

  private async head(settings: { repository: string; branch: string; token: string }) {
    const result = headSchema.safeParse(JSON.parse(await this.github(settings, `git/ref/heads/${settings.branch}`)) as unknown);
    if (!result.success) throw sourceError();
    return result.data.object.sha;
  }

  async pull(): Promise<CatalogueSource> {
    const url = this.config.get('CATALOGUE_SOURCE_URL');
    if (!url) throw new ConflictException('CATALOGUE_SYNC_DISABLED');
    const settings = this.settings();
    if (!settings) {
      const raw = await this.request(url);
      return { document: parseDocument(raw), commit: createHash('sha256').update(raw).digest('hex') };
    }
    const commit = await this.head(settings);
    const blob = blobSchema.safeParse(JSON.parse(await this.github(settings, `contents/${settings.path}?ref=${commit}`)) as unknown);
    if (!blob.success) throw sourceError();
    const { repository, branch, path } = settings;
    return {
      document: parseDocument(Buffer.from(blob.data.content, 'base64').toString('utf8')),
      commit, git: { repository, branch, path, blob: blob.data.sha },
    };
  }

  async openPr(previewId: string, document: Document, source: CatalogueSource) {
    const settings = this.settings();
    if (!settings?.token || !source.git || source.git.repository !== settings.repository ||
      source.git.branch !== settings.branch || source.git.path !== settings.path) {
      throw new ConflictException('CATALOGUE_PR_UNAVAILABLE');
    }
    const branch = `monet/catalogue-${previewId}`;
    const html = z.array(prSchema);
    const matches = html.safeParse(JSON.parse(await this.github(settings, `pulls?state=all&head=${encodeURIComponent(settings.repository.split('/')[0] + ':' + branch)}`)) as unknown);
    if (!matches.success) throw sourceError();
    if (matches.data[0]) return matches.data[0].html_url;
    if (await this.head(settings) !== source.commit) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
    try {
      await this.github(settings, 'git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: source.commit });
    } catch (error) {
      // A retry after branch creation can continue only on the same preview's branch.
      const found = headSchema.safeParse(JSON.parse(await this.github(settings, `git/ref/heads/${branch}`)) as unknown);
      if (!found.success) throw error;
    }
    const content = Buffer.from(JSON.stringify(document, null, 2) + '\n').toString('base64');
    const route = `contents/${settings.path}`;
    const existing = blobSchema.safeParse(JSON.parse(await this.github(settings, `${route}?ref=${encodeURIComponent(branch)}`)) as unknown);
    if (!existing.success) throw sourceError();
    if (existing.data.content.replace(/\s+/g, '') !== content) {
      if (existing.data.sha !== source.git.blob) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
      await this.github(settings, route, 'PUT', { message: 'Share MONET catalogue entries', branch, content, sha: source.git.blob });
    }
    const opened = prSchema.safeParse(JSON.parse(await this.github(settings, 'pulls', 'POST', {
      head: branch, base: settings.branch, title: 'Share MONET catalogue entries',
      body: 'Review the product, category, variant and mapping changes in the shared catalogue.',
    })) as unknown);
    if (!opened.success) throw sourceError();
    return opened.data.html_url;
  }
}
