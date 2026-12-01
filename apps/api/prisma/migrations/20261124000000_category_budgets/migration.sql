CREATE TABLE "category_budgets" (
    "id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "category_id" UUID NOT NULL,
    "limit_eur" DECIMAL(14,2) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "category_budgets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "category_budgets_limit_positive" CHECK ("limit_eur" > 0),
    CONSTRAINT "category_budgets_month_start" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "category_budgets_category_id_fkey" FOREIGN KEY ("category_id")
        REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "category_budgets_active_month_category_key"
    ON "category_budgets"("month", "category_id") WHERE "deleted_at" IS NULL;
CREATE INDEX "category_budgets_category_id_idx" ON "category_budgets"("category_id");

REVOKE DELETE, TRUNCATE ON TABLE "category_budgets" FROM "app";
