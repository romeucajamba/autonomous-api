import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from '../infra/prisma/prisma.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { RedisService } from '../infra/redis/redis.service.js';
import { QueuesModule } from '../infra/queues/queues.module.js';
import { WorkersModule } from '../modules/worker/workers.module.js';
import { UsersModule } from '../modules/users/users.module.js';
import { AuthModule } from '../modules/auth/auth.module.js';
import { AuditModule } from '../modules/audit/audit.module.js';
import { CardsModule } from '../modules/cards/cards.module.js';
import { AdminModule } from '../modules/admin/admin.module.js';
import { ServiceCategoryModule } from '../modules/service-category/service-category.module.js';
import { ProvidersModule } from '../modules/providers/providers.module.js';
import { BookingsModule } from '../modules/bookings/bookings.module.js';
import { ChatModule } from '../modules/chat/chat.module.js';
import { ReviewsModule } from '../modules/reviews/reviews.module.js';
import { PaymentsModule } from '../modules/payments/payments.module.js';
import { WalletModule } from '../modules/wallet/wallet.module.js';
import { WithdrawalsModule } from '../modules/withdrawals/withdrawals.module.js';
import { RefundsModule } from '../modules/refunds/refunds.module.js';
import { VirtualCardModule } from '../modules/virtual-card/virtual-card.module.js';
import { FinanceModule } from '../modules/finance/finance.module.js';
import { NotificationsModule } from '../modules/notifications/notifications.module.js';
import { DisputesModule } from '../modules/disputes/disputes.module.js';
import { SecurityModule } from '../modules/security/security.module.js';
import { SmsModule } from '../infra/sms/sms.module.js';
import { EmailModule } from '../infra/email/email.module.js';
import { UploadModule } from '../infra/upload/upload.module.js';
import { VerificationModule } from '../infra/verification/verification.module.js';
import { ObservabilityModule } from '../infra/observability/observability.module.js';
import { HttpLoggingInterceptor } from '../common/interceptors/logging.interceptor.js';

import { validateEnv, getEnvFilePaths, env } from '../config/env.config.js';
import appConfig from '../config/app.config.js';
import databaseConfig from '../config/database.config.js';
import jwtConfig from '../config/jwt.config.js';
import redisConfig from '../config/redis.config.js';
import { RedisThrottlerStorage } from '../common/guards/redis-throttler.storage.js';
import { ApiAccessGuard } from '../common/guards/api-access.guard.js';
import { ApiThrottlerGuard } from '../common/guards/throuttler.guard.js';
import { CsrfProtectionGuard } from '../common/guards/csrf-protection.guard.js';
import { HeavyOperationInterceptor } from '../common/interceptors/heavy-operation.interceptor.js';
import { WafAnomalyMiddleware } from '../common/middleware/waf-anomaly.middleware.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Estratégia de Múltiplos Ambientes: Cascata hierárquica (dev / test / staging / prod) com validação Zod e namespaces tipados
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: getEnvFilePaths(),
      load: [appConfig, databaseConfig, jwtConfig, redisConfig],
      validate: validateEnv,
    }),
    ObserveModule.forRoot({
      appKey: env.OBSERVE_APP_KEY,
      appSecret: env.OBSERVE_APP_SECRET,
      serviceId: env.APP_NAME,
    }),
    PrismaModule,
    RedisModule,
    QueuesModule,
    SmsModule,
    EmailModule,
    UploadModule,
    VerificationModule,
    ObservabilityModule,
    // Rate Limiting global multi-nível com armazenamento distribuído em Redis (com fallback local)
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule, RedisModule],
      inject: [ConfigService, RedisService],
      useFactory: (configService: ConfigService, redisService: RedisService) => {
        const defaultTtlMs =
          (Number(configService.get<string>('THROTTLE_TTL')) || 60) * 1000;
        const defaultLimit =
          Number(configService.get<string>('THROTTLE_LIMIT')) || 100;

        return {
          storage: new RedisThrottlerStorage(redisService),
          throttlers: [
            {
              name: 'short',
              ttl: 1000,
              limit: 15,
            },
            {
              name: 'default',
              ttl: defaultTtlMs,
              limit: defaultLimit,
            },
            {
              name: 'long',
              ttl: 900_000,
              limit: defaultLimit * 12,
            },
          ],
          errorMessage:
            'Demasiadas tentativas num curto intervalo de tempo. Por favor, aguarde um momento antes de tentar novamente.',
        };
      },
    }),
    AuditModule,
    UsersModule,
    AuthModule,
    CardsModule,
    AdminModule,
    ServiceCategoryModule,
    ProvidersModule,
    BookingsModule,
    ChatModule,
    ReviewsModule,
    PaymentsModule,
    WalletModule,
    WithdrawalsModule,
    RefundsModule,
    VirtualCardModule,
    FinanceModule,
    NotificationsModule,
    DisputesModule,
    SecurityModule,
    WorkersModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    WafAnomalyMiddleware,
    {
      provide: APP_GUARD,
      useClass: ApiAccessGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ApiThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CsrfProtectionGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: HttpLoggingInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: HeavyOperationInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(WafAnomalyMiddleware).forRoutes('*');
  }
}
