import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RedisModule } from './redis/redis.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { HealthModule } from './health/health.module.js';
import { UsersModule } from './users/users.module.js';
import { AccountsModule } from './accounts/accounts.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { TransactionsModule } from './transactions/transactions.module.js';
import { EventsModule } from './events/events.module.js';
import { TagsModule } from './tags/tags.module.js';
import { ReceiptsModule } from './receipts/receipts.module.js';
import { ProductsModule } from './products/products.module.js';
import { InboxModule } from './inbox/inbox.module.js';
import { ReportingModule } from './reporting/reporting.module.js';
import { BudgetsModule } from './budgets/budgets.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { PriceAlertsModule } from './price-alerts/price-alerts.module.js';
import { ShoppingModule } from './shopping/shopping.module.js';
import { LeafletsModule } from './leaflets/leaflets.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PocketMoneyModule } from './pocket-money/pocket-money.module.js';
import { RecurringModule } from './recurring/recurring.module.js';
import { SearchModule } from './search/search.module.js';
import { ServiceFoodModule } from './service-food/service-food.module.js';

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    RedisModule,
    AuditModule,
    AuthModule,
    HealthModule,
    UsersModule,
    AccountsModule,
    CategoriesModule,
    TransactionsModule,
    EventsModule,
    TagsModule,
    ReceiptsModule,
    ProductsModule,
    InboxModule,
    ReportingModule,
    BudgetsModule,
    SettingsModule,
    PriceAlertsModule,
    ShoppingModule,
    LeafletsModule,
    NotificationsModule,
    RecurringModule,
    SearchModule,
    PocketMoneyModule,
    ServiceFoodModule,
  ],
})
export class AppModule {}
