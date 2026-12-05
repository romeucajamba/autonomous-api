import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { Test } from '@nestjs/testing';
import { SwaggerModule } from '@nestjs/swagger';
import { buildSwaggerConfig, SWAGGER_TAGS } from './swagger.config.js';
import { AppController } from '../bootstrap/app.controller.js';
import { AdminProvidersController } from '../modules/admin/admin-providers.controller.js';
import { AdminUsersController } from '../modules/admin/admin-users.controller.js';
import { AuthController } from '../modules/auth/auth.controller.js';
import { BookingsController } from '../modules/bookings/bookings.controller.js';
import { CardsController } from '../modules/cards/cards.controller.js';
import { ChatController } from '../modules/chat/chat.controller.js';
import { DisputesController } from '../modules/disputes/disputes.controller.js';
import { FinanceController } from '../modules/finance/finance.controller.js';
import { NotificationsController } from '../modules/notifications/notifications.controller.js';
import { PaymentsController } from '../modules/payments/payments.controller.js';
import { CatalogController } from '../modules/providers/catalog.controller.js';
import { ProvidersController } from '../modules/providers/providers.controller.js';
import { RefundsController } from '../modules/refunds/refunds.controller.js';
import { ReviewsController } from '../modules/reviews/reviews.controller.js';
import { SecurityController } from '../modules/security/security.controller.js';
import { ServiceCategoryController } from '../modules/service-category/service-category.controller.js';
import { UsersController } from '../modules/users/users.controller.js';
import { VirtualCardController } from '../modules/virtual-card/virtual-card.controller.js';
import { WalletController } from '../modules/wallet/wallet.controller.js';
import { WithdrawalsController } from '../modules/withdrawals/withdrawals.controller.js';

function collectControllerFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectControllerFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.controller.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Swagger / OpenAPI Configuration', () => {
  it('deve construir um documento OpenAPI 3.0 válido com esquemas JWT-auth e API-Access-Token e todas as tags', () => {
    const config = buildSwaggerConfig();

    expect(config.openapi).toBe('3.0.0');
    expect(config.info.title).toBe('Autonomous API');
    expect(config.info.version).toBe('1.0.0');
    expect(config.components?.securitySchemes?.['JWT-auth']).toBeDefined();
    expect(config.components?.securitySchemes?.['API-Access-Token']).toBeDefined();
    expect(config.tags?.length).toBe(SWAGGER_TAGS.length);
  });

  it('deve garantir que todas as @ApiTags usadas pelos controllers estão registadas em SWAGGER_TAGS', () => {
    const srcDir = path.resolve(process.cwd(), 'src');
    const controllers = collectControllerFiles(srcDir);
    const registeredTags = new Set(SWAGGER_TAGS.map((t) => t.name));

    const missingTags: string[] = [];
    for (const file of controllers) {
      const content = fs.readFileSync(file, 'utf8');
      const matches = [...content.matchAll(/@ApiTags\(\s*['"]([^'"]+)['"]\s*\)/g)];
      expect(matches.length, `Controller sem @ApiTags: ${file}`).toBeGreaterThan(0);

      for (const match of matches) {
        const tag = match[1];
        if (!registeredTags.has(tag)) {
          missingTags.push(`${tag} (${path.relative(process.cwd(), file)})`);
        }
      }
    }

    expect(missingTags).toEqual([]);
  });

  it('deve expor no documento OpenAPI gerado as rotas de todos os 21 controllers da API', async () => {
    const allControllers = [
      AppController,
      AdminProvidersController,
      AdminUsersController,
      AuthController,
      BookingsController,
      CardsController,
      ChatController,
      DisputesController,
      FinanceController,
      NotificationsController,
      PaymentsController,
      CatalogController,
      ProvidersController,
      RefundsController,
      ReviewsController,
      SecurityController,
      ServiceCategoryController,
      UsersController,
      VirtualCardController,
      WalletController,
      WithdrawalsController,
    ];

    const moduleRef = await Test.createTestingModule({
      controllers: allControllers,
    })
      .useMocker(() => ({}))
      .compile();

    const app = moduleRef.createNestApplication();
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig(), {
      deepScanRoutes: true,
    });

    const paths = Object.keys(document.paths);
    const tagsFound = new Set<string>();
    for (const pathItem of Object.values(document.paths)) {
      for (const op of Object.values(pathItem as Record<string, any>)) {
        if (op && Array.isArray(op.tags)) {
          for (const t of op.tags) tagsFound.add(t);
        }
      }
    }

    // Todos os 21 domínios/tags devem aparecer com rotas reais no documento OpenAPI
    for (const tag of SWAGGER_TAGS) {
      expect(tagsFound.has(tag.name), `Tag sem rotas no Swagger: ${tag.name}`).toBe(true);
    }

    // Verifica rotas-chave de integração Frontend & Mobile
    expect(paths).toContain('/api/health');
    expect(paths).toContain('/auth/login');
    expect(paths).toContain('/auth/register');
    expect(paths).toContain('/users/me');
    expect(paths).toContain('/service-categories');
    expect(paths).toContain('/providers');
    expect(paths).toContain('/requests');
    expect(paths).toContain('/requests/auto-match');
    expect(paths).toContain('/payments');
    expect(paths).toContain('/wallet/balance');
    expect(paths).toContain('/withdrawals');
    expect(paths).toContain('/refunds');
    expect(paths.some((p) => p.startsWith('/virtual-cards'))).toBe(true);
    expect(paths).toContain('/disputes');
    expect(paths).toContain('/notifications');
    expect(paths).toContain('/finance/dashboard/realtime');
    expect(paths).toContain('/security/privacy/policy');
    expect(paths.length).toBeGreaterThan(150);

    await app.close();
  });
});
