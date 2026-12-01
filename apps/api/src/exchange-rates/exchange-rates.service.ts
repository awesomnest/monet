import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { Currency } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { ECB_CURRENCIES, fetchEcbRates } from './ecb.client.js';

@Injectable()
export class ExchangeRatesService {
  constructor(private readonly prisma: PrismaService) {}

  latest(
    currency: Currency,
    date: Date,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return db.exchangeRate.findFirst({
      where: { currency, rateDate: { lte: date }, source: 'ECB' },
      orderBy: { rateDate: 'desc' },
    });
  }

  async refresh(signal = AbortSignal.timeout(60_000)): Promise<void> {
    signal.throwIfAborted();
    const latestDates = await this.prisma.exchangeRate.groupBy({
      by: ['currency'],
      where: { currency: { in: [...ECB_CURRENCIES] }, source: 'ECB' },
      _max: { rateDate: true },
    });
    // Backfill on the first run. On later runs, start at the oldest watermark so
    // every currency catches up even if its latest publication differs.
    const startDate =
      latestDates.length === ECB_CURRENCIES.length
        ? latestDates
            .map((row) => row._max.rateDate!)
            .sort((a, b) => a.getTime() - b.getTime())[0]
        : undefined;
    const rates = await fetchEcbRates(startDate, signal);
    await this.prisma.$transaction(async (tx) => {
      for (let offset = 0; offset < rates.length; offset += 1000) {
        signal.throwIfAborted();
        await tx.exchangeRate.createMany({
          data: rates.slice(offset, offset + 1000),
          skipDuplicates: true,
        });
      }
      signal.throwIfAborted();
    }, { timeout: 20_000 });
  }
}
