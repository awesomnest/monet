CREATE TYPE "ExchangeRateSource" AS ENUM ('ECB');

CREATE TABLE "exchange_rates" (
    "currency" "Currency" NOT NULL,
    "rate_date" DATE NOT NULL,
    "rate" DECIMAL(18, 8) NOT NULL,
    "source" "ExchangeRateSource" NOT NULL,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("currency", "rate_date"),
    CONSTRAINT "exchange_rates_valid_rate" CHECK ("currency" <> 'EUR' AND "rate" > 0)
);

ALTER TABLE "transactions"
  ADD COLUMN "exchange_rate_date" DATE,
  ADD CONSTRAINT "transactions_ecb_rate_date" CHECK (
    CASE WHEN "conversion_mode" = 'ECB' THEN
      "currency" <> 'EUR' AND "exchange_rate" IS NOT NULL
      AND "exchange_rate_date" IS NOT NULL AND "exchange_rate_date" <= "occurred_on"
    ELSE
      "exchange_rate_date" IS NULL
    END
  );

-- Keep category references on transactions and products after a soft delete.
REVOKE DELETE, TRUNCATE ON TABLE "categories" FROM "app";
