import { describe, it, expect, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { AppModule } from './app.module.js';
import { PrismaService } from '../infra/prisma/prisma.service.js';
import { RedisService } from '../infra/redis/redis.service.js';
import { QUEUE_NAMES } from '../infra/queues/queues.constants.js';

describe('AppModule DI Bootstrap Verification', () => {
  it('deve resolver 100% dos módulos, controllers, guards e serviços da aplicação sem erros de DI', async () => {
    const mockQueue = {
      add: vi.fn().mockResolvedValue({ id: 'job-1' }),
      getJobCounts: vi.fn().mockResolvedValue({ waiting: 0, active: 0 }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const builder = Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        $connect: vi.fn().mockResolvedValue(undefined),
        $disconnect: vi.fn().mockResolvedValue(undefined),
        $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
      })
      .overrideProvider(RedisService)
      .useValue({
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
        del: vi.fn().mockResolvedValue(undefined),
        ping: vi.fn().mockResolvedValue('PONG'),
        getClient: vi.fn().mockReturnValue({
          status: 'ready',
          ping: vi.fn().mockResolvedValue('PONG'),
          quit: vi.fn().mockResolvedValue('OK'),
        }),
      });

    for (const queueName of Object.values(QUEUE_NAMES)) {
      builder.overrideProvider(getQueueToken(queueName)).useValue(mockQueue);
    }

    const moduleRef = await builder.compile();
    expect(moduleRef).toBeDefined();
    await moduleRef.close();
  }, 20000);
});
