import { ValidationPipe, type INestApplication, type ModuleMetadata } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import { GlobalExceptionFilter } from '../../src/common/filters/global-exception.js';
import { JwtAuthGuard } from '../../src/common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../src/common/guards/rbac.guard.js';
import { env } from '../../src/config/env.config.js';
import { Role } from '../../src/generated/prisma/client.js';
import type { JwtPayload } from '../../src/common/types/jwt-payload.type.js';

export interface IntegrationTestContext {
  app: INestApplication;
  jwtService: JwtService;
  signToken: (payload: Partial<JwtPayload> & { sub: string; role: Role }) => string;
}

export async function createIntegrationApp(
  metadata: ModuleMetadata,
): Promise<IntegrationTestContext> {
  const moduleBuilder = Test.createTestingModule({
    imports: [
      JwtModule.register({
        secret: env.JWT_SECRET,
        signOptions: { expiresIn: '1h' },
      }),
      ...(metadata.imports ?? []),
    ],
    controllers: metadata.controllers ?? [],
    providers: [
      Reflector,
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) => (key === 'JWT_SECRET' ? env.JWT_SECRET : undefined),
        },
      },
      JwtAuthGuard,
      RolesGuard,
      ...(metadata.providers ?? []),
    ],
  });

  const moduleRef = await moduleBuilder.compile();
  const app = moduleRef.createNestApplication();

  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  await app.init();

  const jwtService = moduleRef.get(JwtService);
  const signToken = (payload: Partial<JwtPayload> & { sub: string; role: Role }) =>
    jwtService.sign({
      email: `${payload.sub}@autonomous.ao`,
      sessionId: `sess-${payload.sub}`,
      tokenType: 'access',
      ...payload,
    });

  return { app, jwtService, signToken };
}

/**
 * Cria um armazenamento em memória compatível com FinancialAuditService (ledger SHA-256 encadeado)
 */
export function createInMemoryFinancialAuditPrisma() {
  const logs: any[] = [];
  let seq = 1;

  const prisma = {
    financialAuditLog: {
      findFirst: async () => (logs.length > 0 ? logs[logs.length - 1] : null),
      create: async ({ data }: { data: any }) => {
        const record = {
          id: `fa-${seq++}`,
          ...data,
          createdAt: new Date(Date.now() + seq * 10),
        };
        logs.push(record);
        return record;
      },
      findMany: async () => [...logs],
      count: async () => logs.length,
    },
  };

  return { prisma, logs };
}
