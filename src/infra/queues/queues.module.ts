import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { parseRedisUrl } from '../../config/redis.config.js';
import { env } from '../../config/env.config.js';
import { QUEUE_NAMES } from './queues.constants.js';
import { QueuesService } from './queues.service.js';

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const redisUrl = configService.get<string>('REDIS_URL') || env.REDIS_URL;
        const parsed = parseRedisUrl(redisUrl);
        return {
          connection: {
            ...parsed,
            // Obrigatório pelo BullMQ para workers bloqueantes
            maxRetriesPerRequest: null,
          },
          prefix: configService.get<string>('REDIS_KEY_PREFIX') || env.REDIS_KEY_PREFIX,
          defaultJobOptions: {
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 2000,
            },
            removeOnComplete: {
              age: 3600,
              count: 500,
            },
            removeOnFail: {
              age: 86400,
              count: 1000,
            },
          },
        };
      },
    }),
    BullModule.registerQueue(
      { name: QUEUE_NAMES.NOTIFICATIONS },
      { name: QUEUE_NAMES.PAYMENTS },
      { name: QUEUE_NAMES.MATCHING },
      { name: QUEUE_NAMES.PAYMENT_RECONCILIATION },
    ),
  ],
  providers: [QueuesService],
  exports: [BullModule, QueuesService],
})
export class QueuesModule {}
