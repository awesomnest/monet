import { describe, expect, it } from 'vitest';
import { extractLeafletOffersWithVisionAi, parseAiLeafletContent } from './leaflet-ai-extractor.js';

describe('leaflet-ai-extractor', () => {
  it('parses fenced JSON vision output into validated promotional offers', () => {
    const preview = parseAiLeafletContent(
      '```json\n{"merchantName":"Lidl","validFrom":"2026-04-10","validTo":"2026-04-16","offers":[{"rawTitle":"Maslo 250g","promoPrice":"1,89","regularPrice":"2,99","sizeAmount":"0.250","sizeUnit":"KG","loyaltyProgram":"Lidl Plus"}]}\n```',
    );
    expect(preview).toMatchObject({
      merchantName: 'Lidl',
      validFrom: '2026-04-10',
      validTo: '2026-04-16',
    });
    expect(preview.offers).toHaveLength(1);
    expect(preview.offers[0]!.promoPrice).toBe('1.89');
  });

  it('calls configured AI connection with vision payload and parses response', async () => {
    const result = await extractLeafletOffersWithVisionAi(
      {
        provider: 'OPENAI',
        url: 'https://api.example.invalid/v1/chat/completions',
        model: 'gpt-4o-mini',
        models: ['gpt-4o-mini'],
        headers: { Authorization: 'Bearer sk-test' },
      },
      Buffer.from('fake-img').toString('base64'),
      'image/jpeg',
      async () =>
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  merchantName: 'Tesco',
                  validFrom: '2026-04-10',
                  validTo: '2026-04-16',
                  offers: [{ rawTitle: 'Káva 1kg', promoPrice: '9.99', loyaltyProgram: 'Clubcard' }],
                }),
              },
            },
          ],
        }),
    );
    expect(result.merchantName).toBe('Tesco');
    expect(result.offers[0]!.loyaltyProgram).toBe('Clubcard');
  });
});
