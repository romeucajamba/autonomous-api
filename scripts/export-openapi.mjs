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

function resolveSchemaRef(schema, rootDoc, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return {};
  if (schema.$ref && typeof schema.$ref === 'string') {
    if (seen.has(schema.$ref)) return {};
    seen.add(schema.$ref);
    const name = schema.$ref.replace('#/components/schemas/', '');
    const target = rootDoc?.components?.schemas?.[name];
    return resolveSchemaRef(target, rootDoc, seen);
  }
  return schema;
}

function buildExampleFromSchema(schema, rootDoc, depth = 0) {
  if (!schema || depth > 4) return null;
  const resolved = resolveSchemaRef(schema, rootDoc);
  if (resolved.example !== undefined) return resolved.example;
  if (resolved.default !== undefined) return resolved.default;
  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return resolved.enum[0];

  const type = resolved.type || (resolved.properties ? 'object' : undefined);
  if (type === 'object' || resolved.properties) {
    const obj = {};
    for (const [propKey, propSchema] of Object.entries(resolved.properties || {})) {
      obj[propKey] = buildExampleFromSchema(propSchema, rootDoc, depth + 1);
    }
    return obj;
  }
  if (type === 'array') {
    const item = buildExampleFromSchema(resolved.items, rootDoc, depth + 1);
    return item !== null ? [item] : [];
  }
  if (type === 'integer' || type === 'number') return resolved.minimum ?? 100;
  if (type === 'boolean') return true;
  if (resolved.format === 'email') return 'cliente@exemplo.ao';
  if (resolved.format === 'uuid') return '00000000-0000-4000-8000-000000000001';
  if (resolved.format === 'date-time') return '2026-12-07T12:00:00.000Z';
  return 'string';
}

/**
 * Converte o documento OpenAPI 3.0 numa Postman Collection v2.1.0 nativa,
 * 100% compatível com a extensão Postman para VS Code e Postman Desktop.
 */
function convertOpenApiToPostmanV21(document) {
  const folderMap = new Map();
  const httpMethods = ['get', 'post', 'put', 'patch', 'delete'];

  for (const [rawPath, pathItem] of Object.entries(document.paths || {})) {
    for (const method of httpMethods) {
      const op = pathItem?.[method];
      if (!op) continue;

      const tagName = (Array.isArray(op.tags) && op.tags[0]) || 'Geral';
      if (!folderMap.has(tagName)) {
        folderMap.set(tagName, []);
      }

      // Converte /users/{id} -> /users/:id para formato nativo Postman
      const postmanPath = rawPath.replace(/\{([^}]+)\}/g, ':$1');
      const pathSegments = postmanPath.split('/').filter(Boolean);

      const queryParams = [];
      const pathVariables = [];
      const headers = [
        {
          key: 'X-API-Access-Token',
          value: 'Bearer {{apiAccessToken}}',
          type: 'text',
          description: 'Token global de acesso à API (API_ACCESS_TOKEN do .env)',
        },
      ];

      for (const param of op.parameters || []) {
        const exampleVal =
          param.example !== undefined
            ? String(param.example)
            : param.schema?.default !== undefined
              ? String(param.schema.default)
              : '';

        if (param.in === 'query') {
          queryParams.push({
            key: param.name,
            value: exampleVal,
            description: param.description || '',
            disabled: !param.required,
          });
        } else if (param.in === 'path') {
          pathVariables.push({
            key: param.name,
            value: exampleVal || `{{${param.name}}}`,
            description: param.description || '',
          });
        } else if (param.in === 'header' && param.name.toLowerCase() !== 'authorization') {
          headers.push({
            key: param.name,
            value: exampleVal,
            type: 'text',
            description: param.description || '',
            disabled: !param.required,
          });
        }
      }

      let body;
      const jsonBodySchema = op.requestBody?.content?.['application/json']?.schema;
      const multipartSchema = op.requestBody?.content?.['multipart/form-data']?.schema;

      if (jsonBodySchema) {
        headers.push({ key: 'Content-Type', value: 'application/json', type: 'text' });
        const exampleObj = buildExampleFromSchema(jsonBodySchema, document);
        body = {
          mode: 'raw',
          raw: JSON.stringify(exampleObj ?? {}, null, 2),
          options: { raw: { language: 'json' } },
        };
      } else if (multipartSchema) {
        const resolved = resolveSchemaRef(multipartSchema, document);
        const formdata = Object.entries(resolved.properties || {}).map(([k, v]) => {
          const isFile = v?.format === 'binary';
          return {
            key: k,
            type: isFile ? 'file' : 'text',
            ...(isFile ? { src: '' } : { value: String(v?.example ?? '') }),
            description: v?.description || '',
          };
        });
        body = { mode: 'formdata', formdata };
      }

      const isPublicAuthRoute =
        rawPath.startsWith('/auth/login') ||
        rawPath.startsWith('/auth/register') ||
        rawPath.startsWith('/auth/activate') ||
        rawPath.startsWith('/auth/forgot-password') ||
        rawPath.startsWith('/auth/reset-password') ||
        rawPath.startsWith('/auth/challenge') ||
        rawPath.startsWith('/api/health');

      const requestObj = {
        method: method.toUpperCase(),
        header: headers,
        url: {
          raw: `{{baseUrl}}${postmanPath}`,
          host: ['{{baseUrl}}'],
          path: pathSegments,
          ...(queryParams.length > 0 ? { query: queryParams } : {}),
          ...(pathVariables.length > 0 ? { variable: pathVariables } : {}),
        },
        ...(body ? { body } : {}),
        description: op.description || op.summary || '',
        ...(isPublicAuthRoute
          ? {
              auth: {
                type: 'bearer',
                bearer: [{ key: 'token', value: '{{apiAccessToken}}', type: 'string' }],
              },
            }
          : {}),
      };

      const item = {
        name: op.summary || `${method.toUpperCase()} ${rawPath}`,
        request: requestObj,
        response: [],
      };

      // Script automático no POST /auth/login para guardar o JWT em {{jwtToken}}
      if (method === 'post' && rawPath === '/auth/login') {
        item.event = [
          {
            listen: 'test',
            script: {
              type: 'text/javascript',
              exec: [
                'if (pm.response.code === 200) {',
                '  const json = pm.response.json();',
                '  const token = json?.tokens?.accessToken || json?.accessToken;',
                '  const refresh = json?.tokens?.refreshToken || json?.refreshToken;',
                '  if (token) pm.collectionVariables.set("jwtToken", token);',
                '  if (refresh) pm.collectionVariables.set("refreshToken", refresh);',
                '}',
              ],
            },
          },
        ];
      }

      folderMap.get(tagName).push(item);
    }
  }

  const folders = Array.from(folderMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, items]) => ({ name, item: items }));

  return {
    info: {
      name: 'Autonomous API (Postman v2.1)',
      description:
        'Colecção oficial do Autonomous API (252 operações). Configure baseUrl, apiAccessToken e faça POST /auth/login — o jwtToken é preenchido automaticamente!',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: {
      type: 'bearer',
      bearer: [{ key: 'token', value: '{{jwtToken}}', type: 'string' }],
    },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:3000', type: 'string' },
      { key: 'apiAccessToken', value: 'COLE_SEU_API_ACCESS_TOKEN_AQUI', type: 'string' },
      { key: 'jwtToken', value: '', type: 'string' },
      { key: 'refreshToken', value: '', type: 'string' },
    ],
    item: folders,
  };
}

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

  const openApiPath = path.resolve(process.cwd(), 'docs/autonomous-api-openapi.json');
  const postmanPath = path.resolve(process.cwd(), 'docs/autonomous-api.postman_collection.json');
  fs.mkdirSync(path.dirname(openApiPath), { recursive: true });

  fs.writeFileSync(openApiPath, JSON.stringify(document, null, 2), 'utf8');

  const postmanCollection = convertOpenApiToPostmanV21(document);
  fs.writeFileSync(postmanPath, JSON.stringify(postmanCollection, null, 2), 'utf8');

  const pathCount = Object.keys(document.paths || {}).length;
  const folderCount = postmanCollection.item.length;
  const opCount = postmanCollection.item.reduce((sum, f) => sum + f.item.length, 0);

  console.log(
    `[SWAGGER_EXPORT] OpenAPI 3.0 -> ${openApiPath} (${pathCount} rotas, ${opCount} operações)`,
  );
  console.log(
    `[POSTMAN_EXPORT] Postman v2.1 -> ${postmanPath} (${folderCount} pastas, ${opCount} requests, ${Math.round(fs.statSync(postmanPath).size / 1024)} KB)`,
  );
  await app.close();
}

exportOpenApi().catch((err) => {
  console.error('[SWAGGER_EXPORT_ERROR]', err);
  process.exit(1);
});
