import type { OpenAPIObject } from '@nestjs/swagger';
import { SWAGGER_COMPONENT_SCHEMAS, type SwaggerSchemaObject } from './swagger-schemas.js';

type PathItem = NonNullable<OpenAPIObject['paths'][string]>;
type Operation = NonNullable<PathItem['get']>;
type ResponseEntry = Record<string, any>;

const ref = (name: string): SwaggerSchemaObject => ({ $ref: `#/components/schemas/${name}` });

const jsonContent = (schema: SwaggerSchemaObject) => ({
  'application/json': { schema },
});

const wrapAction = (
  fieldName: string,
  itemSchema: string,
  exampleMsg: string,
): SwaggerSchemaObject => ({
  type: 'object',
  required: ['message', fieldName],
  properties: {
    message: { type: 'string', example: exampleMsg },
    [fieldName]: ref(itemSchema),
  },
});

const arrayOf = (itemSchema: string): SwaggerSchemaObject => ({
  type: 'array',
  items: ref(itemSchema),
});

/**
 * Resolve o schema de resposta de sucesso (200/201) adequado a cada rota da API.
 */
function resolveSuccessSchema(routePath: string, method: string): SwaggerSchemaObject {
  const m = method.toLowerCase();

  // --- Saúde do Sistema ---
  if (routePath === '/' || routePath === '/info' || routePath === '/v2/info') {
    return ref('ApiInfoResponse');
  }
  if (routePath === '/api/health/live') return ref('LivenessResponse');
  if (routePath === '/api/health/ready' || routePath === '/api/health') {
    return ref('ReadinessResponse');
  }

  // --- Autenticação & Sessões ---
  if (routePath === '/auth/register' || routePath === '/auth/register-provider') {
    return ref('AuthRegisterResponse');
  }
  if (
    routePath === '/auth/login' ||
    routePath === '/auth/google' ||
    routePath === '/auth/activate-account' ||
    routePath === '/auth/2fa/verify-login'
  ) {
    return ref('AuthLoginResponse');
  }
  if (routePath === '/auth/refresh') {
    return {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Sessão renovada com sucesso.' },
        tokens: ref('AuthTokens'),
      },
    };
  }
  if (routePath === '/auth/2fa/setup') return ref('Auth2faSetupResponse');
  if (routePath === '/auth/sessions' && m === 'get') return ref('AuthSessionsResponse');
  if (routePath === '/auth/me') return ref('SafeUserResponse');
  if (routePath.startsWith('/auth/')) return ref('MessageResponse');

  // --- Utilizadores & Perfis ---
  if (routePath === '/users/me' && (m === 'get' || m === 'patch')) {
    return ref('SafeUserResponse');
  }
  if (routePath === '/users/me/profile') return ref('ProfileResponse');
  if (routePath === '/users/me/avatar') return ref('AvatarUploadResponse');
  if (routePath === '/users/me/addresses' && m === 'get') {
    return arrayOf('UserAddressResponse');
  }
  if (routePath.startsWith('/users/me/addresses')) {
    return m === 'delete' ? ref('MessageResponse') : ref('UserAddressResponse');
  }
  if (routePath === '/users/me/favorites' && m === 'get') {
    return arrayOf('FavoriteProviderResponse');
  }
  if (routePath.startsWith('/users/me/favorites')) {
    return {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Favoritos atualizados com sucesso.' },
        favorites: arrayOf('FavoriteProviderResponse'),
      },
    };
  }
  if (routePath.startsWith('/users/')) return ref('MessageResponse');

  // --- Categorias & Subcategorias ---
  if (routePath === '/service-categories' && m === 'get') {
    return ref('PaginatedCategoriesResponse');
  }
  if (routePath.includes('/subcategories')) {
    if (m === 'get') return arrayOf('ServiceSubcategoryResponse');
    if (m === 'delete') return ref('MessageResponse');
    return ref('ServiceSubcategoryResponse');
  }
  if (routePath.startsWith('/service-categories')) {
    return m === 'delete' ? ref('MessageResponse') : ref('ServiceCategoryResponse');
  }

  // --- Catálogo & Prestadores ---
  if (routePath === '/catalog' && m === 'get') {
    return {
      type: 'object',
      properties: {
        data: arrayOf('CatalogItemResponse'),
        meta: ref('PaginationMeta'),
      },
    };
  }
  if (routePath === '/catalog/my') return arrayOf('CatalogItemResponse');
  if (routePath.startsWith('/catalog')) {
    return m === 'delete' ? ref('MessageResponse') : ref('CatalogItemResponse');
  }

  if (routePath === '/providers' && m === 'get') return ref('PaginatedProvidersResponse');
  if (routePath.includes('/calendar') || routePath === '/providers/me/agenda') {
    if (m === 'get') return arrayOf('ProviderCalendarSlotResponse');
    if (m === 'delete') return ref('MessageResponse');
    return ref('ProviderCalendarSlotResponse');
  }
  if (routePath.includes('/stats') || routePath.includes('/badges')) {
    return ref('ProviderStatsResponse');
  }
  if (routePath.includes('/posts')) {
    if (m === 'get') return arrayOf('ProviderPostResponse');
    if (m === 'delete') return ref('MessageResponse');
    return ref('ProviderPostResponse');
  }
  if (routePath.includes('/certificates')) {
    if (m === 'get') return arrayOf('ProviderCertificateResponse');
    if (m === 'delete') return ref('MessageResponse');
    return ref('ProviderCertificateResponse');
  }
  if (routePath.includes('/verifications')) {
    return m === 'get'
      ? arrayOf('ProviderVerificationResponse')
      : ref('ProviderVerificationResponse');
  }
  if (routePath === '/providers/me/categories') {
    return arrayOf('ServiceCategoryResponse');
  }
  if (routePath.startsWith('/providers')) return ref('ProviderSummaryResponse');

  // --- Solicitações de Serviço (Bookings) ---
  if (routePath === '/requests' && m === 'get') return ref('PaginatedBookingsResponse');
  if (routePath === '/requests/auto-match' || routePath === '/requests/urgent') {
    return ref('AutoMatchResponse');
  }
  if (routePath === '/requests/{id}' && m === 'get') return ref('BookingRequestResponse');
  if (routePath === '/requests' && m === 'post') return ref('BookingRequestResponse');
  if (routePath === '/requests/{id}/photos') {
    return {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Foto anexada à solicitação com sucesso.' },
        photoUrl: { type: 'string', example: '/uploads/requests/photo-1.jpg' },
        photos: { type: 'array', items: { type: 'string' } },
      },
    };
  }
  if (routePath.startsWith('/requests')) return ref('BookingActionResponse');

  // --- Chat Temporário ---
  if (routePath.includes('/messages')) {
    if (m === 'get') return ref('PaginatedChatMessagesResponse');
    return wrapAction('data', 'ChatMessageResponse', 'Mensagem processada com sucesso.');
  }
  if (routePath.includes('/rooms')) {
    if (routePath.endsWith('/rooms')) {
      return {
        type: 'object',
        properties: {
          data: arrayOf('ChatRoomResponse'),
          meta: ref('PaginationMeta'),
        },
      };
    }
    return ref('ChatRoomResponse');
  }

  // --- Avaliações & Reputação ---
  if (routePath.endsWith('/reputation')) return ref('ClientReputationSummary');
  if (routePath.startsWith('/reviews')) {
    if (m === 'get') return ref('PaginatedReviewsResponse');
    return wrapAction('review', 'ReviewResponse', 'Avaliação registada com sucesso.');
  }

  // --- Pagamentos, Cupões & Faturação ---
  if (routePath === '/payments/methods') return ref('PaymentMethodsResponse');
  if (routePath === '/payments/coupons/validate') {
    return {
      type: 'object',
      properties: {
        valid: { type: 'boolean', example: true },
        coupon: ref('CouponResponse'),
        discountAmount: { type: 'integer', example: 4000 },
        finalAmount: { type: 'integer', example: 16000 },
      },
    };
  }
  if (routePath.startsWith('/payments/coupons')) {
    if (m === 'get') return arrayOf('CouponResponse');
    if (m === 'delete') return ref('MessageResponse');
    return ref('CouponResponse');
  }
  if (routePath.includes('/invoice')) {
    return routePath === '/payments/invoices'
      ? {
          type: 'object',
          properties: {
            data: arrayOf('InvoiceResponse'),
            meta: ref('PaginationMeta'),
          },
        }
      : ref('InvoiceResponse');
  }
  if (routePath === '/payments/requests/{requestId}/gpay-reference') {
    return ref('ProviderReferenceCreatedResponse');
  }
  if (routePath === '/payments/requests/{requestId}/reference') {
    return ref('RequestPaymentReferenceResponse');
  }
  if (routePath === '/payments' && m === 'post') return ref('PaymentCreatedResponse');
  if (routePath === '/payments' && m === 'get') return ref('PaginatedPaymentsResponse');
  if (routePath === '/payments/{id}' && m === 'get') return ref('PaymentResponse');
  if (routePath.startsWith('/payments')) {
    return wrapAction('payment', 'PaymentResponse', 'Pagamento atualizado com sucesso.');
  }

  // --- Carteira Digital (Wallet) ---
  if (routePath === '/wallet/balance') return ref('WalletBalanceResponse');
  if (routePath === '/wallet/summary') return ref('WalletSummaryResponse');
  if (routePath === '/wallet/transactions') return ref('PaginatedWalletTransactionsResponse');
  if (routePath.startsWith('/wallet')) {
    return {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Movimento de carteira processado com sucesso.' },
        balance: ref('WalletBalanceResponse'),
        transaction: ref('WalletTransactionItem'),
      },
    };
  }

  // --- Cartões & Cartão Virtual ---
  if (routePath === '/cards' && m === 'get') return arrayOf('CardResponse');
  if (routePath.startsWith('/cards')) {
    return m === 'delete' ? ref('MessageResponse') : ref('CardResponse');
  }
  if (routePath.includes('/topups/limits')) {
    return {
      type: 'object',
      properties: {
        singleMax: { type: 'integer', example: 500000 },
        dailyLimit: { type: 'integer', example: 1000000 },
        monthlyLimit: { type: 'integer', example: 5000000 },
        usedToday: { type: 'integer', example: 50000 },
        usedThisMonth: { type: 'integer', example: 150000 },
      },
    };
  }
  if (routePath.includes('/topup')) {
    return m === 'get'
      ? {
          type: 'object',
          properties: {
            data: arrayOf('VirtualCardTopupResponse'),
            meta: ref('PaginationMeta'),
          },
        }
      : wrapAction('topup', 'VirtualCardTopupResponse', 'Carregamento processado com sucesso.');
  }
  if (routePath.includes('/transactions')) return ref('PaginatedWalletTransactionsResponse');
  if (routePath === '/virtual-cards' && m === 'get') return arrayOf('VirtualCardResponse');
  if (routePath === '/virtual-cards/admin/all') {
    return {
      type: 'object',
      properties: {
        data: arrayOf('VirtualCardResponse'),
        meta: ref('PaginationMeta'),
      },
    };
  }
  if (routePath.startsWith('/virtual-cards')) {
    return m === 'get'
      ? ref('VirtualCardResponse')
      : wrapAction('card', 'VirtualCardResponse', 'Cartão virtual atualizado com sucesso.');
  }

  // --- Saques (Withdrawals) ---
  if (routePath === '/withdrawals/limits') {
    return {
      type: 'object',
      properties: {
        autoApproveMax: { type: 'integer', example: 50000 },
        dailyLimit: { type: 'integer', example: 500000 },
        monthlyLimit: { type: 'integer', example: 3000000 },
        usedToday: { type: 'integer', example: 0 },
        usedThisMonth: { type: 'integer', example: 40000 },
      },
    };
  }
  if (routePath === '/withdrawals' && m === 'get') return ref('PaginatedWithdrawalsResponse');
  if (routePath === '/withdrawals/{id}' && m === 'get') return ref('WithdrawalResponse');
  if (routePath.startsWith('/withdrawals')) {
    return wrapAction('withdrawal', 'WithdrawalResponse', 'Saque processado com sucesso.');
  }

  // --- Reembolsos (Refunds) ---
  if (routePath === '/refunds' && m === 'get') return ref('PaginatedRefundsResponse');
  if (routePath === '/refunds/{id}' && m === 'get') return ref('RefundResponse');
  if (routePath.startsWith('/refunds')) {
    return wrapAction('refund', 'RefundResponse', 'Reembolso processado com sucesso.');
  }

  // --- Disputas ---
  if (routePath === '/disputes' && m === 'get') return ref('PaginatedDisputesResponse');
  if (routePath === '/disputes/{id}' && m === 'get') return ref('DisputeResponse');
  if (routePath === '/disputes/{id}/evidence') {
    return wrapAction('evidence', 'DisputeEvidenceResponse', 'Evidência anexada com sucesso.');
  }
  if (routePath.startsWith('/disputes')) {
    return wrapAction('dispute', 'DisputeResponse', 'Disputa atualizada com sucesso.');
  }

  // --- Notificações ---
  if (routePath === '/notifications' && m === 'get') return ref('PaginatedNotificationsResponse');
  if (routePath === '/notifications/unread-count') return ref('UnreadCountResponse');
  if (routePath.startsWith('/notifications')) return ref('MessageResponse');

  // --- Administração ---
  if (routePath === '/admin/dashboard/overview') return ref('AdminDashboardOverviewResponse');
  if (routePath === '/admin/audit-logs') return ref('PaginatedAuditLogsResponse');
  if (routePath === '/admin/users/permissions/matrix') {
    return {
      type: 'object',
      additionalProperties: { type: 'array', items: { type: 'string' } },
      example: {
        SUPER_ADMIN: ['MANAGE_USERS', 'MANAGE_ADMIN_LEVELS', 'VIEW_FINANCE', 'EXPORT_FINANCE'],
        SUPPORT: ['MANAGE_DISPUTES', 'MODERATE_CHAT', 'MODERATE_REVIEWS'],
        FINANCIAL: ['VIEW_FINANCE', 'EXPORT_FINANCE', 'MANAGE_WITHDRAWALS', 'MANAGE_REFUNDS'],
      },
    };
  }
  if (routePath === '/admin/users' && m === 'get') return ref('PaginatedUsersResponse');
  if (routePath === '/admin/users/{id}' && m === 'delete') return ref('MessageResponse');
  if (routePath.startsWith('/admin/users')) return ref('SafeUserResponse');
  if (routePath === '/admin/providers' && m === 'get') return ref('PaginatedProvidersResponse');
  if (routePath === '/admin/providers/verifications') {
    return {
      type: 'object',
      properties: {
        data: arrayOf('ProviderVerificationResponse'),
        meta: ref('PaginationMeta'),
      },
    };
  }
  if (routePath.startsWith('/admin/providers')) {
    return wrapAction('profile', 'ProviderSummaryResponse', 'Prestador atualizado com sucesso.');
  }

  // --- Contabilidade & Finanças ---
  if (routePath === '/finance/dashboard/realtime') return ref('FinanceRealtimeDashboardResponse');
  if (routePath === '/finance/summary') return ref('FinanceSummaryResponse');
  if (routePath === '/finance/reconciliation') return ref('FinanceReconciliationResponse');
  if (routePath === '/finance/reconciliation/report') {
    return ref('ReconciliationExecutiveReportResponse');
  }
  if (routePath === '/finance/reconciliation/run' && m === 'post') {
    return ref('ReconciliationRunResponse');
  }
  if (routePath === '/finance/reconciliation/discrepancies/{id}/adjust' && m === 'post') {
    return ref('ReconciliationAdjustmentResultResponse');
  }
  if (routePath === '/finance/reconciliation/webhooks/replay' && m === 'post') {
    return ref('WebhookReplayResponse');
  }
  if (routePath.startsWith('/finance')) {
    return {
      type: 'object',
      properties: {
        currency: { type: 'string', example: 'AOA' },
        data: { type: 'array', items: { type: 'object', additionalProperties: true } },
        summary: { type: 'object', additionalProperties: true },
      },
    };
  }

  // --- Observabilidade & Infra-estrutura ---
  if (routePath === '/health/dependencies' && m === 'get') {
    return ref('TerminusHealthResponse');
  }
  if (routePath === '/observability/metrics' && m === 'get') {
    return ref('ObservabilityMetricsResponse');
  }
  if (routePath === '/observability/dashboard' && m === 'get') {
    return ref('ApplicationDashboardResponse');
  }
  if (routePath === '/observability/profiling' && m === 'get') {
    return ref('ProfilingReportResponse');
  }
  if (routePath === '/observability/business-metrics' && m === 'get') {
    return ref('BusinessMetricsResponse');
  }
  if (routePath === '/observability/queues' && m === 'get') {
    return ref('QueuesHealthResponse');
  }
  if (routePath === '/observability/queues/{queueName}/retry-failed' && m === 'post') {
    return ref('QueueRetryResponse');
  }
  if (routePath.startsWith('/observability/alerts')) {
    return ref('AlertsReportResponse');
  }

  // --- Ficheiros & Media (Cloudinary) ---
  if (routePath === '/files/image' && m === 'post') {
    return wrapAction('file', 'UploadedFileResponse', 'Imagem guardada com sucesso.');
  }
  if (routePath === '/files/document' && m === 'post') {
    return wrapAction('file', 'UploadedFileResponse', 'Documento guardado com sucesso.');
  }
  if (routePath === '/files/info' && m === 'get') {
    return wrapAction('file', 'CloudinaryFileInfoResponse', 'Informações do ficheiro obtidas com sucesso.');
  }
  if (routePath === '/files/replace' && m === 'put') {
    return wrapAction('file', 'UploadedFileResponse', 'Ficheiro alterado com sucesso.');
  }
  if (routePath === '/files' && m === 'delete') {
    return ref('CloudinaryDeleteResponse');
  }

  // --- Segurança, Antifraude & Conformidade ---
  if (routePath === '/security/privacy/policy') return ref('PrivacyPolicyResponse');
  if (routePath === '/security/privacy/my-data') {
    return {
      type: 'object',
      properties: {
        exportedAt: { type: 'string', format: 'date-time' },
        user: ref('SafeUserResponse'),
        requestsCount: { type: 'integer', example: 8 },
        paymentsCount: { type: 'integer', example: 6 },
      },
    };
  }
  if (routePath === '/security/privacy/deletion-request') {
    return wrapAction(
      'deletionRequest',
      'DataDeletionRequestResponse',
      'Pedido de eliminação de dados registado com sucesso.',
    );
  }
  if (routePath === '/security/fraud-alerts' && m === 'get') {
    return ref('PaginatedFraudAlertsResponse');
  }
  if (routePath.startsWith('/security/fraud-alerts')) {
    return wrapAction('alert', 'FraudAlertResponse', 'Alerta antifraude atualizado.');
  }
  if (routePath === '/security/financial-audit') return ref('PaginatedFinancialAuditResponse');
  if (routePath === '/security/financial-audit/verify') return ref('ChainVerificationResponse');
  if (routePath === '/security/admin/deletion-requests' && m === 'get') {
    return {
      type: 'object',
      properties: {
        data: arrayOf('DataDeletionRequestResponse'),
        meta: ref('PaginationMeta'),
      },
    };
  }
  if (routePath === '/security/secrets/rotation-status') {
    return ref('SecretsRotationStatusResponse');
  }
  if (routePath === '/security/secrets/generate-candidate') {
    return ref('SecretCandidateResponse');
  }
  if (routePath.startsWith('/security/admin/')) {
    return {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Rotina de conformidade executada com sucesso.' },
        summary: { type: 'object', additionalProperties: true },
      },
    };
  }

  return ref('MessageResponse');
}

const PUBLIC_NO_FORBIDDEN_PATHS = new Set([
  '/',
  '/api/health',
  '/api/health/live',
  '/api/health/ready',
  '/auth/register',
  '/auth/register-provider',
  '/auth/activate-account',
  '/auth/resend-activation-code',
  '/auth/google',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/refresh',
  '/security/privacy/policy',
  '/payments/webhooks/gpay',
  '/virtual-cards/topups/webhook',
]);

function canTriggerConflict(routePath: string, method: string): boolean {
  const m = method.toLowerCase();
  if (m === 'post') {
    return (
      routePath.startsWith('/auth/register') ||
      routePath === '/requests' ||
      routePath === '/requests/auto-match' ||
      routePath === '/requests/urgent' ||
      routePath === '/payments' ||
      routePath === '/payments/requests/{requestId}/gpay-reference' ||
      routePath === '/payments/coupons' ||
      routePath === '/disputes' ||
      routePath === '/reviews' ||
      routePath === '/reviews/client' ||
      routePath === '/service-categories' ||
      routePath.includes('/subcategories') ||
      routePath === '/admin/users' ||
      routePath === '/withdrawals' ||
      routePath === '/security/privacy/deletion-request' ||
      routePath === '/providers/me/calendar/block' ||
      routePath === '/virtual-cards/issue'
    );
  }
  if (m === 'patch') {
    return routePath === '/requests/{id}/reschedule' || routePath.startsWith('/service-categories');
  }
  return false;
}

function canTriggerNotFound(routePath: string, method: string): boolean {
  if (routePath.includes('{')) return true;
  const m = method.toLowerCase();
  return (
    (m === 'post' &&
      (routePath === '/auth/activate-account' ||
        routePath === '/auth/resend-activation-code' ||
        routePath === '/auth/reset-password' ||
        routePath === '/requests' ||
        routePath === '/requests/auto-match' ||
        routePath === '/requests/urgent' ||
        routePath === '/payments' ||
        routePath === '/payments/coupons/validate' ||
        routePath === '/refunds' ||
        routePath === '/disputes' ||
        routePath === '/reviews' ||
        routePath === '/reviews/client' ||
        routePath === '/wallet/transfer')) ||
    routePath === '/users/me' ||
    routePath === '/auth/me'
  );
}

function attachResponseSchema(
  responses: Record<string, ResponseEntry>,
  status: string,
  defaultDescription: string,
  schema: SwaggerSchemaObject,
): void {
  const existing = responses[status];
  if (existing) {
    if (!existing.content || Object.keys(existing.content).length === 0) {
      existing.content = jsonContent(schema);
    }
    if (!existing.description) {
      existing.description = defaultDescription;
    }
  } else {
    responses[status] = {
      description: defaultDescription,
      content: jsonContent(schema),
    };
  }
}

/**
 * Enriquece o documento OpenAPI 3.0 gerado pelo NestJS garantindo que:
 * 1. Todas as rotas possuem schema estruturado de retorno de sucesso (200/201 ou binário em /finance/export).
 * 2. Todas as rotas documentam os possíveis códigos e formatos de erro (400, 401, 403, 404, 409, 423, 429, 500, 503)
 *    alinhados exatamente ao GlobalExceptionFilter.
 */
export function enrichOpenApiDocument(document: OpenAPIObject): OpenAPIObject {
  document.components = document.components || {};
  document.components.schemas = {
    ...document.components.schemas,
    ...SWAGGER_COMPONENT_SCHEMAS,
  };

  const httpMethods = ['get', 'post', 'put', 'patch', 'delete'] as const;

  for (const [routePath, pathItem] of Object.entries(document.paths || {})) {
    if (!pathItem) continue;

    for (const method of httpMethods) {
      const operation: Operation | undefined = pathItem[method];
      if (!operation) continue;

      operation.responses = operation.responses || {};
      const responses = operation.responses as Record<string, ResponseEntry>;

      // 1. Garante schema de retorno em todas as respostas de sucesso (2xx)
      const existing2xxKeys = Object.keys(responses).filter((k) => /^2\d\d$/.test(k));
      const primarySuccessStatus =
        existing2xxKeys[0] || (method === 'post' ? '201' : '200');

      if (routePath === '/finance/export' && method === 'get') {
        responses[primarySuccessStatus] = {
          description:
            responses[primarySuccessStatus]?.description ||
            'Ficheiro binário exportado (CSV UTF-8, Excel .xls ou PDF 1.4).',
          content: {
            'text/csv': { schema: { type: 'string', format: 'binary' } },
            'application/vnd.ms-excel': { schema: { type: 'string', format: 'binary' } },
            'application/pdf': { schema: { type: 'string', format: 'binary' } },
          },
        };
      } else if (
        (routePath === '/observability/metrics/prometheus' || routePath === '/metrics') &&
        method === 'get'
      ) {
        responses[primarySuccessStatus] = {
          description:
            responses[primarySuccessStatus]?.description ||
            'Métricas em formato textual Prometheus 0.0.4 (OpenMetrics).',
          content: {
            'text/plain': {
              schema: {
                type: 'string',
                example:
                  '# HELP autonomous_http_requests_total Total de requisições HTTP processadas\n# TYPE autonomous_http_requests_total counter\nautonomous_http_requests_total{status_class="2xx"} 120\n',
              },
            },
          },
        };
      } else {
        const successSchema = resolveSuccessSchema(routePath, method);
        const keysToEnrich =
          existing2xxKeys.length > 0 ? existing2xxKeys : [primarySuccessStatus];
        for (const statusKey of keysToEnrich) {
          attachResponseSchema(
            responses,
            statusKey,
            statusKey === '201'
              ? 'Recurso criado com sucesso.'
              : 'Operação executada com sucesso.',
            successSchema,
          );
        }
      }

      // 2. Garante documentação completa de erros por rota (GlobalExceptionFilter)
      const isInfraProbe =
        routePath === '/api/health/live' || routePath === '/api/health/ready';
      const hasBodyOrParams =
        method === 'post' ||
        method === 'patch' ||
        method === 'put' ||
        Boolean(operation.requestBody) ||
        Boolean(operation.parameters && operation.parameters.length > 0);

      if (hasBodyOrParams && !isInfraProbe) {
        attachResponseSchema(
          responses,
          '400',
          'Dados inválidos, campos obrigatórios em falta, tipo incorreto, campos extras não permitidos ou regra de negócio violada (code: VALIDATION_ERROR).',
          ref('ValidationErrorResponse'),
        );
      }

      if (!isInfraProbe) {
        attachResponseSchema(
          responses,
          '401',
          'Não autorizado — token/hash Bearer de acesso à API (API_ACCESS_TOKEN) ausente/inválido ou token JWT de sessão expirado/revogado (code: UNAUTHORIZED).',
          ref('UnauthorizedErrorResponse'),
        );
      }

      if (!PUBLIC_NO_FORBIDDEN_PATHS.has(routePath)) {
        attachResponseSchema(
          responses,
          '403',
          'Acesso proibido — perfil/permissão RBAC insuficiente, conta pendente/suspensa ou tentativa de aceder a recurso de outro utilizador (code: FORBIDDEN).',
          ref('ForbiddenErrorResponse'),
        );
      }

      if (canTriggerNotFound(routePath, method)) {
        attachResponseSchema(
          responses,
          '404',
          'Recurso não encontrado (code: RESOURCE_NOT_FOUND).',
          ref('NotFoundErrorResponse'),
        );
      }

      if (canTriggerConflict(routePath, method)) {
        attachResponseSchema(
          responses,
          '409',
          'Conflito de unicidade ou estado — ex.: email/telefone/BI/NIF já registado, horário já ocupado, pedido já pago ou disputa já aberta (code: CONFLICT).',
          ref('ConflictErrorResponse'),
        );
      }

      if (routePath === '/auth/login' && method === 'post') {
        attachResponseSchema(
          responses,
          '423',
          'Conta temporariamente bloqueada por 15 minutos após 5 tentativas consecutivas falhadas de palavra-passe (code: ACCOUNT_LOCKED).',
          ref('AccountLockedErrorResponse'),
        );
      }

      if (!isInfraProbe) {
        attachResponseSchema(
          responses,
          '429',
          'Limite de requisições por minuto excedido ou bloqueio temporário antifraude (code: RATE_LIMIT_EXCEEDED).',
          ref('RateLimitErrorResponse'),
        );
      }

      if (routePath === '/api/health' || routePath === '/api/health/ready') {
        attachResponseSchema(
          responses,
          '503',
          'Serviço degradado ou base de dados indisponível (code: SERVICE_UNAVAILABLE).',
          ref('ServiceUnavailableErrorResponse'),
        );
      }

      attachResponseSchema(
        responses,
        '500',
        'Erro interno inesperado do servidor (code: INTERNAL_ERROR).',
        ref('InternalServerErrorResponse'),
      );
    }
  }

  return document;
}
