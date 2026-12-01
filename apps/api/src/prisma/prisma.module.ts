import { Global, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { AppConfig } from '../config/app-config.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfig) {
    const schema = config.get('DATABASE_SCHEMA');
    // @prisma/adapter-pg formats Date parameters in UTC without an offset, so every
    // connection must use session timezone=UTC regardless of the server's TZ setting.
    const options = schema ? `-c timezone=UTC -c search_path=${schema}` : '-c timezone=UTC';
    super({
      adapter: new PrismaPg(
        {
          connectionString: config.get('DATABASE_URL'),
          // Raw SQL ($queryRaw) is not schema-qualified by the adapter. The schema name is
          // validated by the env schema (lowercase letters, digits, underscore only).
          options,
        },
        { schema },
      ),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
