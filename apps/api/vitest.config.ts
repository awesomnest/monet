import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    pool: 'vmThreads',
    root: './',
    include: ['**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: [
        'src/accounts/account-access.service.ts',
        'src/audit/audit.service.ts',
        'src/auth/crypto.ts',
        'src/backup/backup-files.ts',
        'src/budgets/budget-periods.ts',
        'src/events/event-recurrence.ts',
        'src/leaflets/leaflet-ai-extractor.ts',
        'src/leaflets/leaflet-feed.adapter.ts',
        'src/receipts/discount-allocation.ts',
        'src/receipts/ekasa-parser.ts',
        'src/receipts/price-observation.ts',
        'src/receipts/price-warnings.ts',
        'src/receipts/qr.ts',
        'src/receipts/units.ts',
        'src/reporting/analytics-query.ts',
        'src/reporting/inflation-query.ts',
        'src/reporting/net-worth-query.ts',
        'src/reporting/predictions-query.ts',
        'src/shopping/shopping-optimizer.ts',
        'src/transactions/money.ts',
        'src/transactions/statement-csv.ts',
      ],
      exclude: ['**/*.spec.ts'],
      thresholds: {
        statements: 80,
        branches: 70,
        functions: 80,
        lines: 82,
      },
    },
  },
});
