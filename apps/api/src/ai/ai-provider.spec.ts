import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConfig } from '../config/app-config.js';
import type { Env } from '../config/env.js';
import { classifyProduct, classifyProductsBatch, clearAiModelCooldowns, testAiConnection } from './ai-provider.js';
import {
  aiConnection,
  aiCredential,
  aiEndpoint,
  encryptAiApiKey,
  isValidAiRetryInterval,
  normalizeAiModels,
  parseAiModels,
  type AiSettings,
} from './ai-settings.js';

const config = new AppConfig(new ConfigService<Env, true>({
  JWT_SECRET: 'ai-test-signing-secret-at-least-32-characters',
  OPENAI_API_KEY: 'openai-test-key',
  AZURE_OPENAI_API_KEY: 'azure-test-key',
  GEMINI_API_KEY: 'gemini-test-key',
  GROQ_API_KEY: 'groq-test-key',
  LOCAL_AI_API_KEY: 'local-test-key',
}));
const connectionFor = (settings: AiSettings) => aiConnection(settings, aiCredential(settings, config));

describe('AI provider connection', () => {
  it('uses the Azure v1 route and only the selected provider credential', () => {
    const endpoint = 'https://example.openai.azure.com';
    expect(connectionFor({ aiProvider: 'AZURE_OPENAI', aiModel: 'deployment', aiEndpoint: endpoint })).toEqual({
      provider: 'AZURE_OPENAI', model: 'deployment', models: ['deployment'], url: `${endpoint}/openai/v1/chat/completions`,
      headers: { 'api-key': 'azure-test-key' }, reasoningMode: 'BALANCED',
    });
    expect(connectionFor({ aiProvider: 'LOCAL', aiModel: 'local', aiEndpoint: 'https://local.test/v1' })).toEqual({
      provider: 'LOCAL', model: 'local', models: ['local'], url: 'https://local.test/v1/chat/completions',
      headers: { Authorization: 'Bearer local-test-key' }, reasoningMode: 'BALANCED',
    });
    expect(connectionFor({ aiProvider: 'GEMINI', aiModel: 'gemini-2.5-flash, gemini-2.5-flash-lite' })).toEqual({
      provider: 'GEMINI', model: 'gemini-2.5-flash', models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'],
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      headers: { Authorization: 'Bearer gemini-test-key' }, reasoningMode: 'BALANCED',
    });
    expect(connectionFor({ aiProvider: 'GROQ', aiModel: 'llama-3.3-70b-versatile, llama-3.1-8b-instant' })).toEqual({
      provider: 'GROQ', model: 'llama-3.3-70b-versatile', models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
      url: 'https://api.groq.com/openai/v1/chat/completions',
      headers: { Authorization: 'Bearer groq-test-key' }, reasoningMode: 'BALANCED',
    });
    expect(aiConnection({ aiProvider: 'GEMINI', aiModel: 'gemini-2.5-flash' }, {})).toBeNull();
    expect(aiConnection({ aiProvider: 'GROQ', aiModel: 'llama-3.3-70b-versatile' }, {})).toBeNull();
    expect(connectionFor({ aiProvider: 'OFF', aiModel: 'ignored' })).toBeNull();
    expect(connectionFor({ aiProvider: 'OPENAI' })).toBeNull();
  });

  it('parses, deduplicates, and validates comma-separated model lists and retry intervals', () => {
    expect(parseAiModels(' gemini-2.5-flash , , gemini-2.5-flash-lite, gemini-2.5-flash ')).toEqual([
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
    ]);
    expect(normalizeAiModels(' , , ')).toBeUndefined();
    expect(normalizeAiModels('a\nb')).toBeUndefined();
    expect(normalizeAiModels(Array.from({ length: 11 }, (_, i) => `m-${i}`).join(', '))).toBeUndefined();
    expect(normalizeAiModels(Array.from({ length: 10 }, (_, i) => `m-${i}`).join(','))).toBe(
      Array.from({ length: 10 }, (_, i) => `m-${i}`).join(', '),
    );

    expect(isValidAiRetryInterval(0)).toBe(true);
    expect(isValidAiRetryInterval(5)).toBe(true);
    expect(isValidAiRetryInterval(60)).toBe(true);
    expect(isValidAiRetryInterval(1440)).toBe(true);
    expect(isValidAiRetryInterval(-1)).toBe(false);
    expect(isValidAiRetryInterval(4)).toBe(false);
    expect(isValidAiRetryInterval(1441)).toBe(false);
    expect(isValidAiRetryInterval(10.5)).toBe(false);
  });

  it('prefers a saved key and rejects it if the provider or endpoint changes', () => {
    const settings = { aiProvider: 'LOCAL', aiModel: 'local', aiEndpoint: 'https://local.test/v1' } as const;
    const saved = { ...settings, encryptedAiApiKey: encryptAiApiKey('saved-local-key', settings, config) };
    expect(connectionFor(saved)?.headers).toEqual({ Authorization: 'Bearer saved-local-key' });
    expect(connectionFor({ ...saved, aiEndpoint: 'https://other.test/v1' })).toBeNull();
    expect(connectionFor({ ...saved, aiProvider: 'AZURE_OPENAI' })).toBeNull();
    expect(aiConnection(settings, {})?.headers).toEqual({});
  });

  it('requires HTTPS and checks the Azure resource hostname', () => {
    expect(aiEndpoint('AZURE_OPENAI', 'https://example.openai.azure.com/openai/v1/')).toBe('https://example.openai.azure.com');
    expect(aiEndpoint('AZURE_OPENAI', 'https://example.openai.azure.com.example/v1')).toBeUndefined();
    expect(aiEndpoint('LOCAL', 'https://user:key@local.test/v1')).toBeUndefined();
    expect(aiEndpoint('LOCAL', 'http://local.test/v1')).toBeUndefined();
  });
});

describe('AI provider response', () => {
  const connection = connectionFor({ aiProvider: 'OPENAI', aiModel: 'fixture' })!;
  const geminiFallback = connectionFor({
    aiProvider: 'GEMINI',
    aiModel: 'gemini-2.5-flash, gemini-2.5-flash-lite, gemini-2.0-flash',
  })!;
  const input = { rawName: 'MRKVA VAZ', merchantName: 'Test shop' };
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAiModelCooldowns();
  });

  it('surfaces a safe timeout when the request is aborted', async () => {
    const signal = AbortSignal.abort();
    const fetch = vi.fn((_url, init: RequestInit) => {
      init.signal?.throwIfAborted();
      return Promise.resolve(new Response());
    });
    vi.stubGlobal('fetch', fetch);
    await expect(classifyProduct(connection, input, signal)).rejects.toMatchObject({ message: 'AI_TIMEOUT', retryable: true });
    expect(fetch).not.toHaveBeenCalled();

    const active = new AbortController();
    const slowFetch = vi.fn((_url, init: RequestInit) => {
      active.abort();
      init.signal?.throwIfAborted();
      return Promise.resolve(new Response());
    });
    vi.stubGlobal('fetch', slowFetch);
    await expect(classifyProduct(connection, input, active.signal)).rejects.toMatchObject({ message: 'AI_TIMEOUT', retryable: true });
    expect(slowFetch).toHaveBeenCalledWith(connection.url, expect.objectContaining({ signal: active.signal, redirect: 'error' }));
  });

  it('retries an unavailable provider without exposing its response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('provider diagnostic', { status: 503 })));
    await expect(classifyProduct(connection, input, new AbortController().signal)).rejects.toMatchObject({
      message: 'AI_PROVIDER_UNAVAILABLE', retryable: true,
    });
  });

  it('falls back across comma-separated models on 429, 404, and truncated responses', async () => {
    const calledModels: string[] = [];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { model: string };
      calledModels.push(body.model);
      if (body.model === 'gemini-2.5-flash') return new Response('rate limited', { status: 429 });
      if (body.model === 'gemini-2.5-flash-lite') return new Response('not found', { status: 404 });
      return Response.json({
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              productName: 'Carrot', categoryName: 'Vegetables', defaultUnit: 'KG', variant: null, confidence: 0.9,
            }),
          },
        }],
      });
    });
    vi.stubGlobal('fetch', fetch);

    const result = await classifyProduct(geminiFallback, input, new AbortController().signal);
    expect(calledModels).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']);
    expect(result).toEqual({
      productName: 'Carrot', categoryName: 'Vegetables', defaultUnit: 'KG', variant: null, confidence: 0.9,
    });
  });

  it('fails fast on 401/403 without calling fallback models', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('bad key', { status: 401 }));
    vi.stubGlobal('fetch', fetch);

    await expect(classifyProduct(geminiFallback, input, new AbortController().signal)).rejects.toMatchObject({
      message: 'AI_PROVIDER_REJECTED', retryable: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves retryable failure when an earlier fallback model hit 429 and a later one hit 404', async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { model: string };
      if (body.model === 'gemini-2.5-flash') return new Response('quota', { status: 429 });
      return new Response('missing model', { status: 404 });
    });
    vi.stubGlobal('fetch', fetch);

    await expect(classifyProduct(geminiFallback, input, new AbortController().signal)).rejects.toMatchObject({
      message: 'AI_PROVIDER_UNAVAILABLE', retryable: true,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('tests every configured model and reports per-model outcomes', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { model: string };
      if (body.model === 'gemini-2.5-flash') return new Response('quota', { status: 429 });
      if (body.model === 'gemini-2.5-flash-lite') return Response.json({ choices: [{ message: { content: 'OK' } }] });
      return new Response('unknown model', { status: 404 });
    }));

    await expect(testAiConnection(geminiFallback, new AbortController().signal)).resolves.toEqual({
      ok: true,
      models: [
        { model: 'gemini-2.5-flash', ok: false, error: 'AI_PROVIDER_UNAVAILABLE' },
        { model: 'gemini-2.5-flash-lite', ok: true },
        { model: 'gemini-2.0-flash', ok: false, error: 'AI_PROVIDER_REJECTED' },
      ],
    });

    const authFetch = vi.fn().mockResolvedValue(new Response('bad key', { status: 401 }));
    vi.stubGlobal('fetch', authFetch);
    await expect(testAiConnection(geminiFallback, new AbortController().signal)).resolves.toEqual({
      ok: false,
      models: [
        { model: 'gemini-2.5-flash', ok: false, error: 'AI_PROVIDER_REJECTED' },
        { model: 'gemini-2.5-flash-lite', ok: false, error: 'AI_PROVIDER_REJECTED' },
        { model: 'gemini-2.0-flash', ok: false, error: 'AI_PROVIDER_REJECTED' },
      ],
    });
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('classifies multiple products in a single batch call, scales max_tokens, and ignores invalid entries', async () => {
    const batchFetch = vi.fn().mockResolvedValue(Response.json({
      choices: [{
        message: {
          content: JSON.stringify([
            {
              index: 0,
              classification: {
                productName: 'Carrot', categoryName: 'Vegetables', defaultUnit: 'KG', variant: null, confidence: 0.92,
              },
            },
            { index: 1, classification: null },
            {
              index: 2,
              classification: {
                productName: 'Bad', categoryName: null, defaultUnit: null, variant: null, confidence: 0.5, productId: '00000000-0000-7000-8000-000000000001',
              },
            },
          ]),
        },
      }],
    }));
    vi.stubGlobal('fetch', batchFetch);

    const results = await classifyProductsBatch(
      connection,
      [input, { rawName: 'UNKNOWN', merchantName: 'Test shop' }, { rawName: 'INVALID', merchantName: 'Test shop' }],
      new AbortController().signal,
    );
    expect(batchFetch).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { productName: 'Carrot', categoryName: 'Vegetables', defaultUnit: 'KG', variant: null, confidence: 0.92 },
      null,
      null,
    ]);

    const hundredItems = Array.from({ length: 100 }, (_, index) => ({
      rawName: `ITEM ${index}`,
      merchantName: 'Test shop',
    }));
    const geminiBatchFetch = vi.fn().mockResolvedValue(Response.json({
      choices: [{ message: { content: '[]' } }],
    }));
    vi.stubGlobal('fetch', geminiBatchFetch);
    await classifyProductsBatch(geminiFallback, hundredItems, new AbortController().signal);
    const body = JSON.parse((geminiBatchFetch.mock.calls[0]![1] as RequestInit).body as string) as { max_tokens: number };
    expect(body.max_tokens).toBe(32_000);
  });

  it('rejects oversized provider responses via Content-Length or streaming cap', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('{}', { status: 200, headers: { 'Content-Length': String(2 * 1024 * 1024) } }),
    ));
    await expect(classifyProduct(connection, input, new AbortController().signal)).rejects.toMatchObject({
      message: 'AI_PROVIDER_UNAVAILABLE', retryable: true,
    });

    const chunk = new Uint8Array(600_000).fill(0x20);
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(oversizedStream, { status: 200 })));
    await expect(classifyProduct(connection, input, new AbortController().signal)).rejects.toMatchObject({
      message: 'AI_PROVIDER_UNAVAILABLE', retryable: true,
    });
  });

  it('normalizes sub-units and numeric sizeAmount, keeps product when only variant is unusable, and accepts null finish_reason', async () => {
    const batchFetch = vi.fn().mockResolvedValue(Response.json({
      choices: [{
        finish_reason: null,
        message: {
          content: JSON.stringify([
            {
              index: 0,
              classification: {
                productName: 'Zavin makový',
                categoryName: 'Pečivo',
                defaultUnit: 'g',
                variant: { name: '400 g', sizeAmount: 400, sizeUnit: 'G' },
                confidence: 0.91,
              },
            },
            {
              index: 1,
              classification: {
                productName: 'Vajcia',
                categoryName: null,
                defaultUnit: 'ks',
                variant: { name: '10 ks', sizeAmount: 10, sizeUnit: 'KS' },
                confidence: 0.88,
              },
            },
            {
              index: 2,
              classification: {
                productName: 'Maslo',
                categoryName: null,
                defaultUnit: 'KG',
                variant: { name: '250 g', sizeAmount: '250 g', sizeUnit: 'KG' },
                confidence: 0.9,
              },
            },
            {
              index: 3,
              classification: {
                productName: 'Minerálka',
                categoryName: null,
                defaultUnit: 'ml',
                variant: { name: '500 ml', sizeAmount: '500', sizeUnit: 'ml' },
                confidence: 0.85,
              },
            },
            {
              index: 4,
              classification: {
                productName: 'Čaj',
                categoryName: null,
                defaultUnit: 'box',
                variant: { name: '20 sáčkov', sizeAmount: '20', sizeUnit: 'BOX' },
                confidence: 0.8,
              },
            },
            {
              index: 5,
              classification: {
                productName: 'Rejected',
                categoryName: null,
                defaultUnit: null,
                variant: null,
                confidence: 0.7,
                categoryId: '00000000-0000-7000-8000-000000000002',
              },
            },
          ]),
        },
      }],
    }));
    vi.stubGlobal('fetch', batchFetch);

    const results = await classifyProductsBatch(
      geminiFallback,
      [
        { rawName: 'BS Zavin kv.mak.400g', merchantName: 'TESCO' },
        { rawName: 'Vajc.p.chov.M-L 10ks', merchantName: 'TESCO' },
        { rawName: 'TS Maslo 250 g', merchantName: 'TESCO' },
        { rawName: 'Minerálka 500ml', merchantName: 'TESCO' },
        { rawName: 'Čaj 20ks', merchantName: 'TESCO' },
        { rawName: 'Invalid root', merchantName: 'TESCO' },
      ],
      new AbortController().signal,
    );

    expect(results).toEqual([
      {
        productName: 'Zavin makový',
        categoryName: 'Pečivo',
        defaultUnit: 'KG',
        variant: { name: '400 g', sizeAmount: '0.4', sizeUnit: 'KG' },
        confidence: 0.91,
      },
      {
        productName: 'Vajcia',
        categoryName: null,
        defaultUnit: 'PIECE',
        variant: { name: '10 ks', sizeAmount: '10', sizeUnit: 'PIECE' },
        confidence: 0.88,
      },
      {
        productName: 'Maslo',
        categoryName: null,
        defaultUnit: 'KG',
        variant: { name: '250 g', sizeAmount: '0.25', sizeUnit: 'KG' },
        confidence: 0.9,
      },
      {
        productName: 'Minerálka',
        categoryName: null,
        defaultUnit: 'L',
        variant: { name: '500 ml', sizeAmount: '0.5', sizeUnit: 'L' },
        confidence: 0.85,
      },
      {
        productName: 'Čaj',
        categoryName: null,
        defaultUnit: null,
        variant: null,
        confidence: 0.8,
      },
      null,
    ]);
  });

  it('sets Gemini reasoning_effort, skips 429-cooled models on follow-up batches, groups by merchant, and sends category prompt', async () => {
    const calledModels: string[] = [];
    const bodies: Array<{
      model: string;
      reasoning_effort?: string;
      messages: { role: string; content: string }[];
    }> = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as (typeof bodies)[number];
      calledModels.push(body.model);
      bodies.push(body);
      if (body.model === 'gemini-2.5-flash') {
        return new Response('rate limit', { status: 429 });
      }
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify([
              {
                index: 0,
                classification: {
                  productName: 'Benzín',
                  categoryName: 'Pohonné hmoty',
                  categoryNameSk: 'Pohonné hmoty',
                  categoryNameEn: 'Fuel',
                  parentCategoryName: 'Doprava',
                  defaultUnit: 'L',
                  variant: null,
                  confidence: 0.94,
                },
              },
              {
                index: 1,
                classification: {
                  productName: 'Banány',
                  categoryName: 'Ovocie',
                  categoryNameSk: null,
                  categoryNameEn: null,
                  parentCategoryName: null,
                  defaultUnit: 'KG',
                  variant: null,
                  confidence: 0.99,
                },
              },
            ]),
          },
        }],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const categories = [
      { nameSk: 'Doprava', nameEn: 'Transport', parentName: null },
      { nameSk: 'Ovocie', nameEn: 'Fruit', parentName: 'Potraviny' },
    ];
    const items = [
      { rawName: 'Natural Ultra 95', merchantName: 'DALITRANS' },
      { rawName: 'Banány voľné', merchantName: 'TESCO' },
    ];

    const first = await classifyProductsBatch(geminiFallback, items, new AbortController().signal, categories);
    expect(calledModels).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);
    expect(bodies[0]!.reasoning_effort).toBe('low');
    expect(bodies[1]!.reasoning_effort).toBe('low');
    expect(bodies[0]!.messages[0]!.content).toContain('Doprava / Transport');
    expect(bodies[0]!.messages[0]!.content).toContain('Potraviny > Ovocie / Fruit');
    expect(JSON.parse(bodies[0]!.messages[1]!.content)).toEqual({
      groups: [
        { merchantName: 'DALITRANS', items: [{ index: 0, rawName: 'Natural Ultra 95' }] },
        { merchantName: 'TESCO', items: [{ index: 1, rawName: 'Banány voľné' }] },
      ],
    });
    expect(first[0]).toMatchObject({
      productName: 'Benzín',
      categoryName: 'Pohonné hmoty',
      categoryNameSk: 'Pohonné hmoty',
      categoryNameEn: 'Fuel',
      parentCategoryName: 'Doprava',
    });

    // Next batch skips gemini-2.5-flash while on cooldown.
    calledModels.length = 0;
    await classifyProductsBatch(geminiFallback, items, new AbortController().signal, categories);
    expect(calledModels).toEqual(['gemini-2.5-flash-lite']);
  });

  it('uses max_completion_tokens for Groq and sets reasoning_effort only on supported Groq reasoning models', async () => {
    const bodies: Array<{ model: string; max_completion_tokens?: number; max_tokens?: number; reasoning_effort?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string) as (typeof bodies)[number]);
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              productName: 'Mrkva', categoryName: 'Zelenina', defaultUnit: 'KG', variant: null, confidence: 0.9,
            }),
          },
        }],
      });
    }));

    const groqLlama = connectionFor({ aiProvider: 'GROQ', aiModel: 'llama-3.3-70b-versatile' })!;
    const groqQwenFast = connectionFor({ aiProvider: 'GROQ', aiModel: 'qwen/qwen3-32b', aiReasoningMode: 'FAST' })!;
    const groqQwenBalanced = connectionFor({ aiProvider: 'GROQ', aiModel: 'qwen/qwen3-32b' })!;
    const groqGptOss = connectionFor({ aiProvider: 'GROQ', aiModel: 'openai/gpt-oss-120b' })!;

    await classifyProduct(groqLlama, input, new AbortController().signal);
    await classifyProduct(groqQwenFast, input, new AbortController().signal);
    await classifyProduct(groqQwenBalanced, input, new AbortController().signal);
    await classifyProduct(groqGptOss, input, new AbortController().signal);

    expect(bodies[0]).toMatchObject({ model: 'llama-3.3-70b-versatile', max_completion_tokens: 1024 });
    expect(bodies[0]!.reasoning_effort).toBeUndefined();
    expect(bodies[0]!.max_tokens).toBeUndefined();
    expect(bodies[1]).toMatchObject({ model: 'qwen/qwen3-32b', reasoning_effort: 'none' });
    expect(bodies[2]).toMatchObject({ model: 'qwen/qwen3-32b' });
    expect(bodies[2]!.reasoning_effort).toBeUndefined();
    expect(bodies[3]).toMatchObject({ model: 'openai/gpt-oss-120b', reasoning_effort: 'low' });
  });

  it('passes existing product names + general-product rules and unwraps wrapped batch/thinking responses', async () => {
    const prompts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: string }[] };
      prompts.push(body.messages[0]!.content);
      return Response.json({
        choices: [{
          message: {
            content: '<think>reasoning...</think>\n```json\n' + JSON.stringify({
              items: [
                {
                  index: 0,
                  rawName: 'Ementál plátky',
                  classification: {
                    productName: 'Syr',
                    categoryName: 'Syry',
                    categoryNameSk: null,
                    categoryNameEn: null,
                    parentCategoryName: null,
                    defaultUnit: 'PIECE',
                    variant: { name: 'Ementál plátky', sizeAmount: '1', sizeUnit: 'PIECE' },
                    confidence: 0.94,
                  },
                },
                {
                  index: 1,
                  classification: {
                    productName: 'Ovocná kapsička',
                    categoryName: 'Detská výživa',
                    categoryNameSk: 'Detská výživa',
                    categoryNameEn: 'Baby Food',
                    parentCategoryName: 'Potraviny',
                    defaultUnit: 'KG',
                    variant: { name: 'Hello Jahoda 100 g', sizeAmount: '100', sizeUnit: 'g' },
                    confidence: 0.91,
                  },
                },
              ],
            }) + '\n```',
          },
        }],
      });
    }));

    const results = await classifyProductsBatch(
      connection,
      [
        { rawName: 'Ementál plátky', merchantName: 'Lidl' },
        { rawName: 'HELLO JAHODA 100 g', merchantName: 'TESCO STORES SR, a.s.' },
      ],
      new AbortController().signal,
      [{ nameSk: 'Syry', nameEn: 'Cheese', parentName: 'Potraviny' }],
      ['Syr', 'Kečup'],
    );

    expect(prompts[0]).toContain('Existing products: Syr, Kečup.');
    expect(prompts[0]).toContain('canonical general product name');
    expect(prompts[0]).toContain('HELLO JAHODA 100 g');
    expect(prompts[0]).toContain('Root > Subcategory');
    expect(prompts[0]).toContain('never assume a shop sells only one category');
    expect(results).toEqual([
      {
        productName: 'Syr',
        categoryName: 'Syry',
        categoryNameSk: null,
        categoryNameEn: null,
        parentCategoryName: null,
        defaultUnit: 'PIECE',
        variant: { name: 'Ementál plátky', sizeAmount: '1', sizeUnit: 'PIECE' },
        confidence: 0.94,
      },
      {
        productName: 'Ovocná kapsička',
        categoryName: 'Detská výživa',
        categoryNameSk: 'Detská výživa',
        categoryNameEn: 'Baby Food',
        parentCategoryName: 'Potraviny',
        defaultUnit: 'KG',
        variant: { name: 'Hello Jahoda 100 g', sizeAmount: '0.1', sizeUnit: 'KG' },
        confidence: 0.91,
      },
    ]);
  });

  it('sends response_format json_object on batch calls and falls back cleanly on HTTP 400', async () => {
    const requestBodies: Array<{ response_format?: { type: string } }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { response_format?: { type: string } };
      requestBodies.push(body);
      if (body.response_format) {
        return new Response('response_format unsupported', { status: 400 });
      }
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify([
              {
                index: 0,
                classification: {
                  productName: 'Kečup',
                  categoryName: 'Omáčky a dochucovadlá',
                  categoryNameSk: null,
                  categoryNameEn: null,
                  parentCategoryName: null,
                  defaultUnit: 'KG',
                  variant: { name: 'Jemný', sizeAmount: '0.5', sizeUnit: 'KG' },
                  confidence: 0.9,
                },
              },
              {
                index: 1,
                classification: {
                  productName: 'Mlieko',
                  categoryName: 'Mlieko a smotana',
                  categoryNameSk: null,
                  categoryNameEn: null,
                  parentCategoryName: null,
                  defaultUnit: 'L',
                  variant: { name: '1L', sizeAmount: '1', sizeUnit: 'L' },
                  confidence: 0.95,
                },
              },
            ]),
          },
        }],
      });
    }));

    const out = await classifyProductsBatch(
      connection,
      [
        { rawName: 'KEČUP JEMNÝ', merchantName: 'Tesco' },
        { rawName: 'MLIEKO 1L', merchantName: 'Tesco' },
      ],
      new AbortController().signal,
    );

    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[0]!.response_format).toEqual({ type: 'json_object' });
    expect(requestBodies[1]!.response_format).toBeUndefined();
    expect(out[0]?.productName).toBe('Kečup');
    expect(out[1]?.productName).toBe('Mlieko');
  });

  it('strips harmless extra fields (brand/reasoning) while rejecting forbidden DB ID keys', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      choices: [{
        message: {
          content: JSON.stringify([
            {
              index: 0,
              classification: {
                productName: 'Syr',
                categoryName: 'Syry',
                categoryNameSk: null,
                categoryNameEn: null,
                parentCategoryName: null,
                defaultUnit: 'PIECE',
                variant: { name: 'Kráľovský syr', sizeAmount: '1', sizeUnit: 'PIECE', brand: 'Rajo' },
                confidence: 0.94,
                brand: 'Rajo',
                reasoning: 'Royal cheese',
              },
            },
            {
              index: 1,
              classification: {
                productName: 'Rejected',
                categoryName: null,
                defaultUnit: null,
                variant: null,
                confidence: 0.8,
                id: '00000000-0000-7000-8000-000000000099',
              },
            },
          ]),
        },
      }],
    })));

    const out = await classifyProductsBatch(
      connection,
      [
        { rawName: 'Kralovsky syr', merchantName: 'Tesco' },
        { rawName: 'Blocked', merchantName: 'Tesco' },
      ],
      new AbortController().signal,
    );

    expect(out[0]).toEqual({
      productName: 'Syr',
      categoryName: 'Syry',
      categoryNameSk: null,
      categoryNameEn: null,
      parentCategoryName: null,
      defaultUnit: 'PIECE',
      variant: { name: 'Kráľovský syr', sizeAmount: '1', sizeUnit: 'PIECE' },
      confidence: 0.94,
    });
    expect(out[1]).toBeNull();
  });

  it('sends household examples, catalogueLanguage, weighed/parsedSize context, and BALANCED vs FAST Gemini reasoning effort', async () => {
    const calls: Array<{ body: { messages: { role: string; content: string }[]; reasoning_effort?: string } }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls.push({ body: JSON.parse(init.body as string) });
      return Response.json({ choices: [{ message: { content: '[]' } }] });
    }));

    const balancedGemini = connectionFor({
      aiProvider: 'GEMINI',
      aiModel: 'gemini-2.5-flash',
      aiReasoningMode: 'BALANCED',
    })!;
    const fastGemini = connectionFor({
      aiProvider: 'GEMINI',
      aiModel: 'gemini-2.5-flash',
      aiReasoningMode: 'FAST',
    })!;

    const batchItems = [
      { rawName: 'BANANY', merchantName: 'Lidl', weighed: true },
      { rawName: 'HELLO JAHODA 100 G', merchantName: 'Tesco', parsedSize: { amount: '0.1', unit: 'KG' as const } },
    ];
    const entries = [{ name: 'Banán', categoryName: 'Ovocie', variants: ['Žltý'] }];
    const examples = [{ rawName: 'KECUP JEMNY', merchantName: 'Tesco', productName: 'Kečup', categoryName: 'Potraviny', variantName: 'Jemný' }];

    await classifyProductsBatch(balancedGemini, batchItems, new AbortController().signal, [], entries, {
      catalogueLanguage: 'EN',
      examples,
    });
    await classifyProductsBatch(fastGemini, batchItems, new AbortController().signal, [], entries, {
      catalogueLanguage: 'AUTO',
      examples,
    });

    expect(calls[0]!.body.reasoning_effort).toBe('low');
    expect(calls[1]!.body.reasoning_effort).toBe('none');
    expect(calls[0]!.body.messages[0]!.content).toContain('Write canonical productName in English');
    expect(calls[0]!.body.messages[0]!.content).toContain('Banán (Ovocie; variants: Žltý)');
    expect(calls[0]!.body.messages[0]!.content).toContain('"KECUP JEMNY" @ Tesco -> product "Kečup", category "Potraviny", variant "Jemný"');
    expect(calls[0]!.body.messages[1]!.content).toContain('"weighed":true');
    expect(calls[0]!.body.messages[1]!.content).toContain('"parsedSize":{"amount":"0.1","unit":"KG"}');
  });
});

