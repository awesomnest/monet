import { describe, expect, it } from 'vitest';
import { JsonFeedLeafletAdapter, parseLeafletFeedJson } from './leaflet-feed.adapter.js';

describe('leaflet-feed.adapter', () => {
  it('parses valid promotional leaflet JSON feeds including Slovak decimal commas', () => {
    const offers = parseLeafletFeedJson({
      offers: [
        {
          merchantName: 'Tesco',
          rawTitle: 'Maslo 250g',
          promoPrice: '1,99',
          regularPrice: '3,49',
          quantity: 1,
          sizeAmount: '0,250',
          sizeUnit: 'KG',
          loyaltyProgram: 'Clubcard',
          validFrom: '2026-04-10',
          validTo: '2026-04-16',
          externalKey: 'tesco-w15-butter',
        },
      ],
    });
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      merchantName: 'Tesco',
      promoPrice: '1.99',
      regularPrice: '3.49',
      sizeAmount: '0.250',
      sizeUnit: 'KG',
      loyaltyProgram: 'Clubcard',
      externalKey: 'tesco-w15-butter',
    });
  });

  it('rejects feeds with invalid dates or non-positive promo prices', () => {
    expect(() =>
      parseLeafletFeedJson({
        offers: [
          {
            merchantName: 'Lidl',
            rawTitle: 'Mlieko',
            promoPrice: '0.00',
            validFrom: '2026-04-10',
            validTo: '2026-04-16',
            externalKey: 'k1',
          },
        ],
      }),
    ).toThrow(/INVALID_LEAFLET_FEED/);

    expect(() =>
      parseLeafletFeedJson({
        offers: [
          {
            merchantName: 'Lidl',
            rawTitle: 'Mlieko',
            promoPrice: '0.89',
            validFrom: '2026-04-20',
            validTo: '2026-04-16',
            externalKey: 'k2',
          },
        ],
      }),
    ).toThrow(/INVALID_LEAFLET_FEED/);
  });

  it('fetches and parses JSON via injected fetchFn and handles HTTP errors', async () => {
    const adapter = new JsonFeedLeafletAdapter('https://example.invalid/feed.json', async () =>
      Response.json({
        offers: [
          {
            merchantName: 'Kaufland',
            rawTitle: 'Káva zrnková 1kg',
            promoPrice: '9.99',
            sizeAmount: '1',
            sizeUnit: 'KG',
            validFrom: '2026-04-10',
            validTo: '2026-04-17',
            externalKey: 'kauf-coffee-1',
          },
        ],
      }),
    );
    const offers = await adapter.fetchOffers();
    expect(offers).toHaveLength(1);
    expect(offers[0]!.merchantName).toBe('Kaufland');

    const failing = new JsonFeedLeafletAdapter(
      'https://example.invalid/fail.json',
      async () => new Response('nope', { status: 503 }),
    );
    await expect(failing.fetchOffers()).rejects.toThrow('LEAFLET_FEED_HTTP_503');
  });
});
