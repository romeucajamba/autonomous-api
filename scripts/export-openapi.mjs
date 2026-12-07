import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Test } from '@nestjs/testing';
import { SwaggerModule } from '@nestjs/swagger';
import { buildSwaggerConfig } from '../dist/config/swagger.config.js';
import { enrichOpenApiDocument } from '../dist/config/swagger-enrichment.js';
import { AppController } from '../dist/bootstrap/app.controller.js';
import { FilesController } from '../dist/infra/upload/files.controller.js';
import { ObservabilityController } from '../dist/infra/observability/observability.controller.js';
import { PrometheusAndTerminusController } from '../dist/infra/observability/prometheus-terminus.controller.js';
import { AdminProvidersController } from '../dist/modules/admin/admin-providers.controller.js';
import { AdminUsersController } from '../dist/modules/admin/admin-users.controller.js';
import { AuthController } from '../dist/modules/auth/auth.controller.js';
import { BookingsController } from '../dist/modules/bookings/bookings.controller.js';
import { CardsController } from '../dist/modules/cards/cards.controller.js';
import { ChatController } from '../dist/modules/chat/chat.controller.js';
import { DisputesController } from '../dist/modules/disputes/disputes.controller.js';
import { FinanceController } from '../dist/modules/finance/finance.controller.js';
import { NotificationsController } from '../dist/modules/notifications/notifications.controller.js';
import { PaymentsController } from '../dist/modules/payments/payments.controller.js';
import { CatalogController } from '../dist/modules/providers/catalog.controller.js';
import { ProvidersController } from '../dist/modules/providers/providers.controller.js';
import { RefundsController } from '../dist/modules/refunds/refunds.controller.js';
import { ReviewsController } from '../dist/modules/reviews/reviews.controller.js';
import { SecurityController } from '../dist/modules/security/security.controller.js';
import { ServiceCategoryController } from '../dist/modules/service-category/service-category.controller.js';
import { UsersController } from '../dist/modules/users/users.controller.js';
import { VirtualCardController } from '../dist/modules/virtual-card/virtual-card.controller.js';
import { WalletController } from '../dist/modules/wallet/wallet.controller.js';
import { WithdrawalsController } from '../dist/modules/withdrawals/withdrawals.controller.js';

const allControllers = [
  AppController,
  FilesController,
  ObservabilityController,
  PrometheusAndTerminusController,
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

async function exportOpenApi() {
  const moduleRef = await Test.createTestingModule({
    controllers: allControllers,
  })
    .useMocker(() => ({}))
    .compile();

  const app = moduleRef.createNestApplication();
  const document = enrichOpenApiDocument(
    SwaggerModule.createDocument(app, buildSwaggerConfig(), {
      deepScanRoutes: true,
    }),
  );
  document.security = [{ 'JWT-auth': [] }, { 'API-Access-Token': [] }];

  const outputPath = path.resolve(process.cwd(), 'docs/autonomous-api-openapi.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(document, null, 2), 'utf8');

  const pathCount = Object.keys(document.paths || {}).length;
  let opCount = 0;
  for (const item of Object.values(document.paths || {})) {
    for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
      if (item && item[m]) opCount++;
    }
  }

  console.log(
    `[SWAGGER_EXPORT] OpenAPI 3.0 JSON exportado com sucesso para ${outputPath} (${pathCount} rotas, ${opCount} operações).`,
  );
  await app.close();
}

exportOpenApi().catch((err) => {
  console.error('[SWAGGER_EXPORT_ERROR]', err);
  process.exit(1);
});
