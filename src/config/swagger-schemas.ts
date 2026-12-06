import type { OpenAPIObject } from '@nestjs/swagger';

export type SwaggerSchemaObject = NonNullable<
  NonNullable<OpenAPIObject['components']>['schemas']
>[string];

const ref = (name: string): SwaggerSchemaObject => ({ $ref: `#/components/schemas/${name}` });

const paginated = (itemSchemaName: string, description: string): SwaggerSchemaObject => ({
  type: 'object',
  description,
  required: ['data', 'meta'],
  properties: {
    data: { type: 'array', items: ref(itemSchemaName) },
    meta: ref('PaginationMeta'),
  },
});

const errorEnvelope = (opts: {
  statusCode: number;
  code: string;
  error: string;
  messageSchema: SwaggerSchemaObject;
  pathExample: string;
  description: string;
}): SwaggerSchemaObject => ({
  type: 'object',
  description: opts.description,
  required: ['success', 'statusCode', 'code', 'error', 'message', 'timestamp', 'path'],
  properties: {
    success: { type: 'boolean', example: false },
    statusCode: { type: 'integer', example: opts.statusCode },
    code: { type: 'string', example: opts.code },
    error: { type: 'string', example: opts.error },
    message: opts.messageSchema,
    details: {
      type: 'object',
      nullable: true,
      additionalProperties: true,
      description: 'Detalhes adicionais do erro (quando aplicável)',
    },
    requestId: {
      type: 'string',
      example: 'req-7f3a9c12-4b8e-4e1a-9a0b-1234567890ab',
      description: 'Identificador de correlação do pedido (X-Request-Id)',
    },
    timestamp: { type: 'string', format: 'date-time', example: '2026-12-05T18:00:00.000Z' },
    path: { type: 'string', example: opts.pathExample },
  },
});

/**
 * Biblioteca completa de schemas OpenAPI 3.0 (erros padronizados do GlobalExceptionFilter +
 * modelos de retorno de todos os 21 domínios da Autonomous API).
 */
export const SWAGGER_COMPONENT_SCHEMAS: Record<string, SwaggerSchemaObject> = {
  // ============================================================================
  // 1. ERROS PADRONIZADOS (GlobalExceptionFilter)
  // ============================================================================
  ValidationErrorResponse: errorEnvelope({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    error: 'Bad Request',
    pathExample: '/auth/register',
    description:
      'Dados de entrada inválidos, campos obrigatórios em falta, tipo incorreto, campos extras não permitidos (forbidNonWhitelisted) ou regra de negócio inválida.',
    messageSchema: {
      oneOf: [
        {
          type: 'array',
          items: { type: 'string' },
          example: [
            'email must be an email',
            'O número de telemóvel é obrigatório.',
            'property campoExtra should not exist',
          ],
        },
        {
          type: 'string',
          example: 'Dados inválidos para esta operação.',
        },
      ],
    },
  }),

  UnauthorizedErrorResponse: errorEnvelope({
    statusCode: 401,
    code: 'UNAUTHORIZED',
    error: 'Unauthorized',
    pathExample: '/users/me',
    description:
      'Token/hash de acesso da API (Bearer API_ACCESS_TOKEN / X-API-Access-Token) ou JWT de utilizador ausente, inválido, expirado ou sessão revogada.',
    messageSchema: {
      type: 'string',
      example:
        'Acesso negado: esta API exige um token/hash de acesso do tipo Bearer. Envie "Authorization: Bearer <API_ACCESS_TOKEN>" ou "X-API-Access-Token: Bearer <API_ACCESS_TOKEN>".',
    },
  }),

  ForbiddenErrorResponse: errorEnvelope({
    statusCode: 403,
    code: 'FORBIDDEN',
    error: 'Forbidden',
    pathExample: '/admin/users',
    description:
      'Utilizador autenticado sem perfil/permissão RBAC necessária (CLIENT, PROVIDER, SUPPORT, FINANCIAL, ADMIN, SUPER_ADMIN), conta suspensa/pendente ou tentativa de aceder a recurso de outro utilizador.',
    messageSchema: {
      type: 'string',
      example: 'Acesso negado: não possui permissões suficientes para realizar esta operação.',
    },
  }),

  NotFoundErrorResponse: errorEnvelope({
    statusCode: 404,
    code: 'RESOURCE_NOT_FOUND',
    error: 'Not Found',
    pathExample: '/requests/3fa85f64-5717-4562-b3fc-2c963f66afa6',
    description: 'Recurso solicitado não existe ou foi removido.',
    messageSchema: {
      type: 'string',
      example: 'O recurso solicitado não foi encontrado.',
    },
  }),

  ConflictErrorResponse: errorEnvelope({
    statusCode: 409,
    code: 'CONFLICT',
    error: 'Conflict',
    pathExample: '/auth/register',
    description:
      'Conflito de unicidade ou estado (email/telefone/BI/NIF já registado, horário já reservado na agenda, solicitação já paga, disputa já aberta ou retenção legal ativa).',
    messageSchema: {
      type: 'string',
      example: 'Já existe um registo com estes dados no sistema.',
    },
  }),

  AccountLockedErrorResponse: errorEnvelope({
    statusCode: 423,
    code: 'ACCOUNT_LOCKED',
    error: 'Locked',
    pathExample: '/auth/login',
    description:
      'Conta temporariamente bloqueada (15 minutos) após 5 tentativas consecutivas falhadas de palavra-passe.',
    messageSchema: {
      type: 'string',
      example:
        'Conta temporariamente bloqueada por excesso de tentativas falhadas. Tente novamente dentro de 15 minutos.',
    },
  }),

  RateLimitErrorResponse: {
    type: 'object',
    description:
      'Limite de requisições por janela (Throttler distribuído via Redis por IP, utilizador autenticado e tipo de cliente) atingido. Inclui cabeçalhos `Retry-After` e `X-RateLimit-*`.',
    properties: {
      success: { type: 'boolean', example: false },
      statusCode: { type: 'integer', example: 429 },
      code: { type: 'string', example: 'RATE_LIMIT_EXCEEDED' },
      error: { type: 'string', example: 'TooManyRequests' },
      message: {
        type: 'string',
        example:
          'Demasiadas requisições (5 permitidas por janela para perfil "public"). Tente novamente em 60 segundos.',
      },
      details: {
        type: 'object',
        properties: {
          retryAfterSeconds: { type: 'integer', example: 60 },
          limit: { type: 'integer', example: 5 },
          resetAt: { type: 'string', format: 'date-time' },
          clientTier: {
            type: 'string',
            enum: ['partner', 'mobile', 'web', 'public'],
            example: 'mobile',
          },
          scope: { type: 'string', enum: ['ip', 'user', 'ip+user'], example: 'user' },
        },
      },
      requestId: { type: 'string', format: 'uuid' },
      timestamp: { type: 'string', format: 'date-time' },
      path: { type: 'string', example: '/auth/login' },
    },
  },

  InternalServerErrorResponse: errorEnvelope({
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    error: 'InternalServerError',
    pathExample: '/payments',
    description: 'Erro interno inesperado no servidor.',
    messageSchema: {
      type: 'string',
      example: 'Ocorreu um erro interno no servidor. Por favor, tente novamente mais tarde.',
    },
  }),

  ServiceUnavailableErrorResponse: errorEnvelope({
    statusCode: 503,
    code: 'SERVICE_UNAVAILABLE',
    error: 'Service Unavailable',
    pathExample: '/api/health',
    description: 'Serviço ou dependência crítica (PostgreSQL / Redis) temporariamente indisponível.',
    messageSchema: {
      type: 'string',
      example: 'Base de dados temporariamente indisponível. Por favor, tente novamente em instantes.',
    },
  }),

  // ============================================================================
  // 2. ESTRUTURAS PARTILHADAS
  // ============================================================================
  PaginationMeta: {
    type: 'object',
    required: ['total', 'page', 'limit', 'totalPages'],
    properties: {
      total: { type: 'integer', example: 42 },
      page: { type: 'integer', example: 1 },
      limit: { type: 'integer', example: 20 },
      totalPages: { type: 'integer', example: 3 },
    },
  },

  MessageResponse: {
    type: 'object',
    required: ['message'],
    properties: {
      message: { type: 'string', example: 'Operação realizada com sucesso.' },
    },
  },

  // ============================================================================
  // 3. AUTENTICAÇÃO & UTILIZADORES
  // ============================================================================
  AuthTokens: {
    type: 'object',
    required: ['accessToken', 'refreshToken'],
    properties: {
      accessToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
      refreshToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
      expiresIn: { type: 'string', example: '15m' },
    },
  },

  ProfileResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid', example: '9f8e7d6c-5b4a-4321-8765-1234567890ab' },
      userId: { type: 'string', format: 'uuid' },
      name: { type: 'string', example: 'Ana Silva' },
      role: { type: 'string', enum: ['client', 'professional'], example: 'client' },
      phone: { type: 'string', nullable: true, example: '+244923456789' },
      avatarUrl: { type: 'string', nullable: true, example: '/uploads/avatars/avatar-1.jpg' },
      bio: { type: 'string', nullable: true, example: 'Especialista em instalações elétricas.' },
      workArea: { type: 'string', nullable: true, example: 'Luanda - Talatona' },
      rating: { type: 'number', example: 4.8 },
      reviewCount: { type: 'integer', example: 27 },
      approvalStatus: {
        type: 'string',
        enum: ['pending', 'approved', 'rejected', 'suspended'],
        example: 'approved',
      },
      isAvailable: { type: 'boolean', example: true },
      clientReputationScore: { type: 'number', example: 4.9 },
      clientReputationTier: { type: 'string', example: 'EXCELENTE' },
    },
  },

  SafeUserResponse: {
    type: 'object',
    description: 'Dados públicos/seguros da conta (sem passwordHash, twoFactorSecret ou documentos cifrados).',
    properties: {
      id: { type: 'string', format: 'uuid', example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' },
      email: { type: 'string', format: 'email', example: 'ana.silva@autonomous.ao' },
      name: { type: 'string', example: 'Ana Silva' },
      phone: { type: 'string', nullable: true, example: '+244923456789' },
      role: {
        type: 'string',
        enum: ['CLIENT', 'PROVIDER', 'SUPPORT', 'FINANCIAL', 'ADMIN', 'SUPER_ADMIN'],
        example: 'CLIENT',
      },
      status: {
        type: 'string',
        enum: ['PENDING_VERIFICATION', 'ACTIVE', 'INACTIVE', 'SUSPENDED'],
        example: 'ACTIVE',
      },
      accountType: { type: 'string', enum: ['individual', 'company'], example: 'individual' },
      identityDocType: { type: 'string', nullable: true, enum: ['BI', 'NIF'], example: 'BI' },
      identityDocMasked: { type: 'string', nullable: true, example: '0045******045' },
      twoFactorEnabled: { type: 'boolean', example: false },
      profile: ref('ProfileResponse'),
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  AuthRegisterResponse: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        example:
          'Registo efetuado com sucesso! Enviámos um código de ativação de 6 dígitos por SMS para o seu telemóvel.',
      },
      requiresActivation: { type: 'boolean', example: true },
      smsSent: { type: 'boolean', example: true },
      emailSent: { type: 'boolean', example: true },
      user: ref('SafeUserResponse'),
    },
  },

  AuthLoginResponse: {
    type: 'object',
    description: 'Retorna tokens JWT + utilizador, ou desafio 2FA quando twoFactorEnabled=true.',
    properties: {
      message: { type: 'string', example: 'Login efetuado com sucesso.' },
      requiresTwoFactor: { type: 'boolean', example: false },
      twoFactorChallengeToken: { type: 'string', nullable: true },
      user: ref('SafeUserResponse'),
      tokens: ref('AuthTokens'),
      sessionId: { type: 'string', format: 'uuid' },
    },
  },

  Auth2faSetupResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: 'Configure a aplicação autenticadora com o segredo/URI fornecido.' },
      secret: { type: 'string', example: 'JBSWY3DPEHPK3PXP' },
      otpauthUrl: { type: 'string', example: 'otpauth://totp/Autonomous:ana@autonomous.ao?secret=JBSWY3DPEHPK3PXP' },
    },
  },

  AuthSessionItem: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      ipAddress: { type: 'string', nullable: true, example: '197.149.10.22' },
      userAgent: { type: 'string', nullable: true, example: 'AutonomousMobile/1.2 (Android)' },
      createdAt: { type: 'string', format: 'date-time' },
      expiresAt: { type: 'string', format: 'date-time' },
    },
  },

  AuthSessionsResponse: {
    type: 'object',
    properties: {
      sessions: { type: 'array', items: ref('AuthSessionItem') },
      total: { type: 'integer', example: 2 },
    },
  },

  AvatarUploadResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: 'Avatar atualizado com sucesso.' },
      avatarUrl: { type: 'string', example: '/uploads/avatars/avatar-123.webp' },
    },
  },

  UserAddressResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      label: { type: 'string', example: 'home' },
      customLabel: { type: 'string', nullable: true },
      street: { type: 'string', example: 'Rua Comandante Gika, Prédio 14' },
      neighborhood: { type: 'string', nullable: true, example: 'Alvalade' },
      city: { type: 'string', example: 'Luanda' },
      province: { type: 'string', nullable: true, example: 'Luanda' },
      reference: { type: 'string', nullable: true, example: 'Junto à farmácia central' },
      latitude: { type: 'number', nullable: true, example: -8.8383 },
      longitude: { type: 'number', nullable: true, example: 13.2344 },
      isDefault: { type: 'boolean', example: true },
    },
  },

  FavoriteProviderResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      providerId: { type: 'string', format: 'uuid' },
      provider: ref('ProviderSummaryResponse'),
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  // ============================================================================
  // 4. CATEGORIAS, PRESTADORES & CATÁLOGO
  // ============================================================================
  ServiceSubcategoryResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      categoryId: { type: 'string', format: 'uuid' },
      name: { type: 'string', example: 'Desentupimento de Esgoto' },
      slug: { type: 'string', example: 'desentupimento-de-esgoto' },
      description: { type: 'string', nullable: true },
      suggestedPrice: { type: 'integer', nullable: true, example: 15000 },
      isActive: { type: 'boolean', example: true },
    },
  },

  ServiceCategoryResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string', example: 'Canalização' },
      slug: { type: 'string', example: 'canalizacao' },
      description: { type: 'string', nullable: true },
      icon: { type: 'string', nullable: true, example: 'wrench' },
      basePriceSuggested: { type: 'integer', nullable: true, example: 12000 },
      isActive: { type: 'boolean', example: true },
      subcategories: { type: 'array', items: ref('ServiceSubcategoryResponse') },
    },
  },

  PaginatedCategoriesResponse: paginated(
    'ServiceCategoryResponse',
    'Lista paginada de categorias e respetivas subcategorias.',
  ),

  CatalogItemResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      providerId: { type: 'string', format: 'uuid' },
      name: { type: 'string', example: 'Instalação de Torneira Misturadora' },
      description: { type: 'string', nullable: true },
      priceAmount: { type: 'integer', example: 18000 },
      currency: { type: 'string', example: 'AOA' },
      estimatedDurationMinutes: { type: 'integer', example: 60 },
      isActive: { type: 'boolean', example: true },
    },
  },

  ProviderSummaryResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      userId: { type: 'string', format: 'uuid' },
      name: { type: 'string', example: 'João Canalizador' },
      workArea: { type: 'string', nullable: true, example: 'Luanda - Talatona' },
      rating: { type: 'number', example: 4.9 },
      reviewCount: { type: 'integer', example: 42 },
      isAvailable: { type: 'boolean', example: true },
      approvalStatus: { type: 'string', example: 'approved' },
      distanceKm: { type: 'number', nullable: true, example: 1.85 },
      minPrice: { type: 'integer', nullable: true, example: 12000 },
      badges: { type: 'array', items: { type: 'string' }, example: ['VERIFIED', 'TOP_RATED'] },
      services: { type: 'array', items: ref('CatalogItemResponse') },
    },
  },

  PaginatedProvidersResponse: paginated(
    'ProviderSummaryResponse',
    'Lista paginada de prestadores filtrados por categoria, avaliação, preço e área.',
  ),

  ProviderCalendarSlotResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      providerId: { type: 'string', format: 'uuid' },
      requestId: { type: 'string', nullable: true },
      slotType: { type: 'string', enum: ['booking', 'manual_block'], example: 'booking' },
      startAt: { type: 'string', format: 'date-time' },
      endAt: { type: 'string', format: 'date-time' },
      note: { type: 'string', nullable: true },
    },
  },

  ProviderStatsResponse: {
    type: 'object',
    properties: {
      providerId: { type: 'string', format: 'uuid' },
      rating: { type: 'number', example: 4.85 },
      reviewCount: { type: 'integer', example: 38 },
      completedJobs: { type: 'integer', example: 51 },
      acceptanceRate: { type: 'number', example: 94.5 },
      avgResponseMinutes: { type: 'number', example: 8 },
      badges: { type: 'array', items: { type: 'string' } },
    },
  },

  ProviderPostResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string', example: 'Remodelação de casa de banho' },
      description: { type: 'string', nullable: true },
      imageUrl: { type: 'string', example: '/uploads/portfolio/img-1.jpg' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  ProviderCertificateResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string', example: 'Certificação Técnica de Baixa Tensão' },
      issuer: { type: 'string', nullable: true, example: 'INEFOP' },
      documentUrl: { type: 'string', nullable: true },
      issuedAt: { type: 'string', format: 'date-time', nullable: true },
    },
  },

  ProviderVerificationResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      verificationType: { type: 'string', example: 'identity_bi' },
      documentNumber: { type: 'string', nullable: true, example: '0045******045' },
      documentUrl: { type: 'string', nullable: true },
      status: { type: 'string', enum: ['pending', 'verified', 'rejected'], example: 'pending' },
      reviewNote: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  // ============================================================================
  // 5. SOLICITAÇÕES DE SERVIÇO (BOOKINGS) & CHAT
  // ============================================================================
  ClientReputationSummary: {
    type: 'object',
    properties: {
      score: { type: 'number', example: 4.9 },
      tier: { type: 'string', example: 'EXCELENTE' },
      completedServices: { type: 'integer', example: 12 },
      cancellationCount: { type: 'integer', example: 1 },
      cancellationRate: { type: 'number', example: 7.7 },
      highCancellationWarning: { type: 'boolean', example: false },
    },
  },

  BookingRequestResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      clientId: { type: 'string', format: 'uuid' },
      providerId: { type: 'string', format: 'uuid' },
      serviceName: { type: 'string', example: 'Reparação de Fuga de Água' },
      description: { type: 'string', example: 'Fuga constante sob o lava-loiça.' },
      location: { type: 'string', nullable: true, example: 'Alvalade, Luanda' },
      serviceDate: { type: 'string', nullable: true, example: '2026-12-20' },
      serviceTime: { type: 'string', nullable: true, example: '10:00' },
      status: {
        type: 'string',
        enum: ['pending', 'quoted', 'accepted', 'in_progress', 'completed', 'cancelled', 'rejected'],
        example: 'pending',
      },
      isUrgent: { type: 'boolean', example: false },
      priceAmount: { type: 'integer', nullable: true, example: 15000 },
      quoteAmount: { type: 'integer', nullable: true, example: 22000 },
      agreedAmount: { type: 'integer', nullable: true, example: 22000 },
      currency: { type: 'string', example: 'AOA' },
      photos: { type: 'array', items: { type: 'string' } },
      chatRoomId: { type: 'string', format: 'uuid', nullable: true },
      clientReputation: ref('ClientReputationSummary'),
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  BookingActionResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: 'Solicitação atualizada com sucesso.' },
      request: ref('BookingRequestResponse'),
    },
  },

  AutoMatchResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: 'Prestador encontrado e vinculado automaticamente!' },
      request: ref('BookingRequestResponse'),
      matchedProvider: ref('ProviderSummaryResponse'),
      chatRoomId: { type: 'string', format: 'uuid' },
    },
  },

  PaginatedBookingsResponse: paginated(
    'BookingRequestResponse',
    'Lista paginada de solicitações de serviço.',
  ),

  ChatRoomResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      requestId: { type: 'string', format: 'uuid' },
      clientId: { type: 'string', format: 'uuid' },
      providerId: { type: 'string', format: 'uuid' },
      isActive: { type: 'boolean', example: true },
      deletedAt: { type: 'string', format: 'date-time', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  ChatMessageResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      chatRoomId: { type: 'string', format: 'uuid' },
      senderId: { type: 'string', format: 'uuid' },
      senderRole: { type: 'string', enum: ['client', 'provider', 'admin'], example: 'client' },
      content: { type: 'string', example: 'Bom dia, pode vir às 10h?' },
      imageUrl: { type: 'string', nullable: true, example: '/uploads/chat/problema-1.jpg' },
      isFlagged: { type: 'boolean', example: false },
      moderationStatus: { type: 'string', nullable: true, example: 'approved' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedChatMessagesResponse: paginated(
    'ChatMessageResponse',
    'Histórico paginado de mensagens da sala de chat.',
  ),

  // ============================================================================
  // 6. AVALIAÇÕES & REPUTAÇÃO
  // ============================================================================
  ReviewResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      requestId: { type: 'string', format: 'uuid' },
      providerId: { type: 'string', format: 'uuid' },
      clientId: { type: 'string', format: 'uuid' },
      rating: { type: 'number', minimum: 0, maximum: 5, example: 5 },
      comment: { type: 'string', nullable: true, example: 'Serviço rápido e profissional!' },
      isRecommended: { type: 'boolean', example: true },
      moderationStatus: { type: 'string', enum: ['approved', 'flagged', 'hidden'], example: 'approved' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedReviewsResponse: paginated('ReviewResponse', 'Lista paginada de avaliações.'),

  // ============================================================================
  // 7. PAGAMENTOS, CARTEIRA, CARTÕES, SAQUES, REEMBOLSOS & DISPUTAS
  // ============================================================================
  CouponResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      code: { type: 'string', example: 'WELCOME20' },
      discountType: { type: 'string', enum: ['percentage', 'fixed'], example: 'percentage' },
      discountValue: { type: 'integer', example: 20 },
      minOrderAmount: { type: 'integer', example: 5000 },
      maxDiscountAmount: { type: 'integer', nullable: true, example: 10000 },
      isActive: { type: 'boolean', example: true },
      validUntil: { type: 'string', format: 'date-time', nullable: true },
    },
  },

  InvoiceResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      invoiceNumber: { type: 'string', example: 'FT-2026-000142' },
      paymentId: { type: 'string', format: 'uuid' },
      subtotal: { type: 'integer', example: 20000 },
      discountAmount: { type: 'integer', example: 4000 },
      totalAmount: { type: 'integer', example: 16000 },
      currency: { type: 'string', example: 'AOA' },
      status: { type: 'string', example: 'issued' },
      issuedAt: { type: 'string', format: 'date-time' },
    },
  },

  PaymentResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      requestId: { type: 'string', format: 'uuid' },
      amount: { type: 'integer', example: 16000 },
      discountAmount: { type: 'integer', example: 4000 },
      platformNet: { type: 'integer', example: 2000 },
      providerNet: { type: 'integer', example: 18000 },
      currency: { type: 'string', example: 'AOA' },
      paymentMethod: {
        type: 'string',
        enum: ['reference'],
        example: 'reference',
      },
      status: { type: 'string', enum: ['processing', 'succeeded', 'payment_failed', 'refunded'], example: 'processing' },
      escrowStatus: { type: 'string', enum: ['held', 'released', 'refunded'], example: 'held' },
      gpayTransactionId: { type: 'string', nullable: true, example: 'AUT0N0M0S6772A9F1' },
      invoice: ref('InvoiceResponse'),
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  GpayPaymentReferenceInfo: {
    type: 'object',
    description: 'Dados da referência Multicaixa/GpayGo para o cliente efetuar o pagamento.',
    properties: {
      gateway: { type: 'string', example: 'gpaygo' },
      gatewayId: { type: 'string', nullable: true, example: 'b99a79af-e7da-4383-9a4e-3da30461ff9e' },
      transactionId: { type: 'string', example: 'AUT0N0M0S6772A9F1' },
      entity: { type: 'string', nullable: true, example: '11445' },
      referenceNumber: { type: 'string', nullable: true, example: '534265764' },
      dueDate: { type: 'string', nullable: true, example: '2026-03-10T12:17:11' },
      amount: { type: 'integer', example: 19000 },
      currency: { type: 'string', example: 'AOA' },
      status: { type: 'string', enum: ['processing', 'succeeded', 'payment_failed', 'canceled'], example: 'processing' },
      escrowStatus: { type: 'string', enum: ['held', 'released', 'refunded'], example: 'held' },
    },
  },

  ProviderReferenceCreatedResponse: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        example: 'Referência de pagamento GpayGo gerada com sucesso e enviada ao cliente para liquidação.',
      },
      payment: ref('PaymentResponse'),
      paymentReference: ref('GpayPaymentReferenceInfo'),
      paymentInstructions: { type: 'object', additionalProperties: true },
    },
  },

  RequestPaymentReferenceResponse: {
    type: 'object',
    properties: {
      requestId: { type: 'string', format: 'uuid' },
      serviceName: { type: 'string', example: 'Reparação de Canalização' },
      paymentId: { type: 'string', format: 'uuid' },
      paymentReference: ref('GpayPaymentReferenceInfo'),
    },
  },

  PaymentCreatedResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: 'Referência de pagamento GpayGo gerada e guardada com sucesso.' },
      payment: ref('PaymentResponse'),
      paymentReference: ref('GpayPaymentReferenceInfo'),
      paymentInstructions: { type: 'object', nullable: true, additionalProperties: true },
    },
  },

  PaymentMethodsResponse: {
    type: 'object',
    properties: {
      methods: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            code: { type: 'string', example: 'reference' },
            label: { type: 'string', example: 'Referência de Pagamento GpayGo (Multicaixa / ATM / Express)' },
            provider: { type: 'string', example: 'gpaygo' },
            instant: { type: 'boolean', example: false },
            supportedCurrencies: { type: 'array', items: { type: 'string' }, example: ['AOA'] },
          },
        },
      },
    },
  },

  PaginatedPaymentsResponse: paginated('PaymentResponse', 'Histórico paginado de pagamentos/recebimentos.'),

  WalletBalanceResponse: {
    type: 'object',
    properties: {
      availableBalance: { type: 'integer', example: 85000 },
      escrowBalance: { type: 'integer', example: 20000 },
      pendingWithdrawals: { type: 'integer', example: 0 },
      currency: { type: 'string', example: 'AOA' },
    },
  },

  WalletSummaryResponse: {
    type: 'object',
    properties: {
      balance: ref('WalletBalanceResponse'),
      totalEarned: { type: 'integer', example: 240000 },
      totalSpent: { type: 'integer', example: 45000 },
      totalWithdrawn: { type: 'integer', example: 150000 },
      totalRefunded: { type: 'integer', example: 10000 },
    },
  },

  WalletTransactionItem: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      type: { type: 'string', example: 'topup' },
      direction: { type: 'string', enum: ['credit', 'debit'], example: 'credit' },
      amount: { type: 'integer', example: 25000 },
      currency: { type: 'string', example: 'AOA' },
      description: { type: 'string', example: 'Carregamento via Multicaixa Express' },
      status: { type: 'string', example: 'completed' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedWalletTransactionsResponse: paginated(
    'WalletTransactionItem',
    'Extrato paginado de movimentos da carteira.',
  ),

  CardResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      holderName: { type: 'string', example: 'ANA SILVA' },
      maskedNumber: { type: 'string', example: '**** **** **** 4521' },
      brand: { type: 'string', example: 'MULTICAIXA' },
      balance: { type: 'integer', example: 50000 },
      currency: { type: 'string', example: 'AOA' },
      isDefault: { type: 'boolean', example: true },
      status: { type: 'string', example: 'active' },
    },
  },

  VirtualCardResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      maskedNumber: { type: 'string', example: '4532 **** **** 8891' },
      expiryMonth: { type: 'integer', example: 12 },
      expiryYear: { type: 'integer', example: 2029 },
      balance: { type: 'integer', example: 75000 },
      currency: { type: 'string', example: 'AOA' },
      status: { type: 'string', enum: ['active', 'frozen', 'blocked_by_admin'], example: 'active' },
      dailyLimit: { type: 'integer', example: 200000 },
      monthlyLimit: { type: 'integer', example: 1500000 },
      perTransactionLimit: { type: 'integer', example: 100000 },
    },
  },

  VirtualCardTopupResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      cardId: { type: 'string', format: 'uuid' },
      amount: { type: 'integer', example: 50000 },
      method: { type: 'string', enum: ['bank_transfer', 'multicaixa_reference', 'gpay'], example: 'multicaixa_reference' },
      reference: { type: 'string', example: 'TOPUP-82736451' },
      status: { type: 'string', enum: ['pending', 'confirmed', 'failed'], example: 'pending' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  WithdrawalResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      amount: { type: 'integer', example: 40000 },
      currency: { type: 'string', example: 'AOA' },
      method: { type: 'string', enum: ['bank_transfer', 'multicaixa_express'], example: 'bank_transfer' },
      iban: { type: 'string', nullable: true, example: 'AO06*****************0123' },
      approvalMode: { type: 'string', enum: ['auto', 'manual'], example: 'auto' },
      status: { type: 'string', enum: ['pending', 'approved', 'paid', 'rejected', 'cancelled'], example: 'paid' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedWithdrawalsResponse: paginated('WithdrawalResponse', 'Histórico paginado de saques.'),

  RefundResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      paymentId: { type: 'string', format: 'uuid' },
      requestId: { type: 'string', format: 'uuid' },
      amount: { type: 'integer', example: 10000 },
      refundType: { type: 'string', enum: ['full', 'partial'], example: 'partial' },
      platformFeeReversed: { type: 'integer', example: 1000 },
      approvalMode: { type: 'string', enum: ['auto', 'manual'], example: 'auto' },
      status: { type: 'string', enum: ['pending', 'processed', 'rejected'], example: 'processed' },
      reason: { type: 'string', example: 'Reembolso parcial acordado.' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedRefundsResponse: paginated('RefundResponse', 'Histórico paginado de reembolsos.'),

  DisputeEvidenceResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      evidenceType: { type: 'string', enum: ['photo', 'document', 'chat_message', 'note'], example: 'photo' },
      fileUrl: { type: 'string', nullable: true },
      chatMessageId: { type: 'string', nullable: true },
      description: { type: 'string', nullable: true },
      submittedByRole: { type: 'string', enum: ['client', 'provider', 'admin'] },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  DisputeResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      requestId: { type: 'string', format: 'uuid' },
      paymentId: { type: 'string', nullable: true },
      category: { type: 'string', example: 'poor_quality' },
      subject: { type: 'string', example: 'Fuga de água voltou após intervenção' },
      description: { type: 'string' },
      priority: { type: 'string', enum: ['normal', 'high', 'urgent'], example: 'high' },
      status: { type: 'string', enum: ['open', 'in_review', 'escalated', 'resolved'], example: 'open' },
      resolutionType: {
        type: 'string',
        nullable: true,
        enum: ['full_refund', 'partial_refund', 'release_to_provider', 'dismissed'],
      },
      resolutionAmount: { type: 'integer', nullable: true },
      resolutionNote: { type: 'string', nullable: true },
      evidences: { type: 'array', items: ref('DisputeEvidenceResponse') },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedDisputesResponse: paginated('DisputeResponse', 'Lista paginada de disputas.'),

  // ============================================================================
  // 8. NOTIFICAÇÕES, ADMINISTRAÇÃO, FINANÇAS, SEGURANÇA & SAÚDE
  // ============================================================================
  NotificationResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      type: { type: 'string', example: 'new_request' },
      title: { type: 'string', example: 'Novo pedido de serviço recebido' },
      body: { type: 'string', example: 'Ana Silva solicitou Canalização em Talatona.' },
      isRead: { type: 'boolean', example: false },
      data: { type: 'object', nullable: true, additionalProperties: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedNotificationsResponse: paginated('NotificationResponse', 'Lista paginada de notificações in-app.'),

  UnreadCountResponse: {
    type: 'object',
    properties: { unreadCount: { type: 'integer', example: 4 } },
  },

  AdminDashboardOverviewResponse: {
    type: 'object',
    properties: {
      totalUsers: { type: 'integer', example: 1240 },
      totalProviders: { type: 'integer', example: 310 },
      pendingProviders: { type: 'integer', example: 14 },
      totalRequests: { type: 'integer', example: 4820 },
      openDisputes: { type: 'integer', example: 3 },
      totalPlatformRevenue: { type: 'integer', example: 4250000 },
    },
  },

  AuditLogResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      userId: { type: 'string', nullable: true },
      action: { type: 'string', example: 'ADMIN_PROVIDER_APPROVED' },
      entity: { type: 'string', example: 'Profile' },
      entityId: { type: 'string', nullable: true },
      details: { type: 'object', nullable: true, additionalProperties: true },
      ipAddress: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedAuditLogsResponse: paginated('AuditLogResponse', 'Lista paginada de logs de auditoria.'),
  PaginatedUsersResponse: paginated('SafeUserResponse', 'Lista paginada de utilizadores.'),

  FinanceSummaryResponse: {
    type: 'object',
    properties: {
      currency: { type: 'string', example: 'AOA' },
      grossVolume: { type: 'integer', example: 15800000 },
      platformCommissionRevenue: { type: 'integer', example: 1580000 },
      escrowHeld: { type: 'integer', example: 420000 },
      totalReleasedToProviders: { type: 'integer', example: 13800000 },
      totalRefunded: { type: 'integer', example: 250000 },
      totalWithdrawn: { type: 'integer', example: 11200000 },
      pendingWithdrawals: { type: 'integer', example: 380000 },
    },
  },

  FinanceRealtimeDashboardResponse: {
    type: 'object',
    properties: {
      generatedAt: { type: 'string', format: 'date-time' },
      revenueToday: { type: 'integer', example: 95000 },
      volumeLast24h: { type: 'integer', example: 950000 },
      escrowHeldNow: { type: 'integer', example: 420000 },
      pendingWithdrawalsCount: { type: 'integer', example: 5 },
      pendingRefundsCount: { type: 'integer', example: 2 },
      openDisputesCount: { type: 'integer', example: 3 },
    },
  },

  FinanceReconciliationResponse: {
    type: 'object',
    properties: {
      isBalanced: { type: 'boolean', example: true },
      totalReceived: { type: 'integer', example: 15800000 },
      totalDistributed: { type: 'integer', example: 15800000 },
      discrepancyAmount: { type: 'integer', example: 0 },
      discrepancies: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },

  FraudAlertResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      userId: { type: 'string', nullable: true },
      alertType: { type: 'string', example: 'multi_account_device' },
      severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], example: 'high' },
      status: { type: 'string', enum: ['open', 'investigating', 'confirmed_fraud', 'false_positive'], example: 'open' },
      description: { type: 'string' },
      ipAddress: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedFraudAlertsResponse: paginated('FraudAlertResponse', 'Lista paginada de alertas antifraude.'),

  FinancialAuditLogResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      transactionType: { type: 'string', example: 'payment_created' },
      entity: { type: 'string', example: 'Payment' },
      entityId: { type: 'string', format: 'uuid' },
      amount: { type: 'integer', example: 16000 },
      platformFee: { type: 'integer', example: 2000 },
      currency: { type: 'string', example: 'AOA' },
      status: { type: 'string', example: 'succeeded' },
      previousHash: { type: 'string', example: '0000000000000000...' },
      entryHash: { type: 'string', example: 'a3f9c2e1b8d4...' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  PaginatedFinancialAuditResponse: paginated(
    'FinancialAuditLogResponse',
    'Registos paginados do ledger financeiro imutável SHA-256.',
  ),

  ChainVerificationResponse: {
    type: 'object',
    properties: {
      valid: { type: 'boolean', example: true },
      checkedEntries: { type: 'integer', example: 152 },
      brokenCount: { type: 'integer', example: 0 },
      brokenEntries: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },

  PrivacyPolicyResponse: {
    type: 'object',
    properties: {
      legalFramework: { type: 'string', example: 'Lei n.º 22/11 (Protecção de Dados Pessoais de Angola)' },
      retentionPeriods: {
        type: 'object',
        properties: {
          chatMessagesDays: { type: 'integer', example: 90 },
          notificationsDays: { type: 'integer', example: 180 },
          deviceSignalsDays: { type: 'integer', example: 365 },
          financialRecordsYears: { type: 'integer', example: 5 },
        },
      },
    },
  },

  DataDeletionRequestResponse: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      userId: { type: 'string', format: 'uuid' },
      status: { type: 'string', enum: ['pending', 'completed', 'rejected'], example: 'pending' },
      reason: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },

  ApiInfoResponse: {
    type: 'object',
    properties: {
      name: { type: 'string', example: 'autonomous-api' },
      version: { type: 'string', example: '0.0.1' },
      environment: { type: 'string', example: 'production' },
      status: { type: 'string', example: 'online' },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },

  LivenessResponse: {
    type: 'object',
    properties: {
      status: { type: 'string', example: 'alive' },
      service: { type: 'string', example: 'autonomous-api' },
      uptimeSeconds: { type: 'integer', example: 3600 },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },

  UploadedFileResponse: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        format: 'uri',
        example: 'https://res.cloudinary.com/autonomous/image/upload/v1740000000/autonomous/avatars/a1b2c3d4.webp',
      },
      publicId: {
        type: 'string',
        nullable: true,
        example: 'autonomous/avatars/a1b2c3d4',
      },
      provider: {
        type: 'string',
        enum: ['cloudinary', 'local'],
        example: 'cloudinary',
      },
      filename: { type: 'string', example: 'a1b2c3d4' },
      relativePath: { type: 'string', example: 'autonomous/avatars/a1b2c3d4' },
      mimeType: { type: 'string', example: 'image/webp' },
      size: { type: 'integer', example: 245760 },
      format: { type: 'string', example: 'webp' },
      width: { type: 'integer', nullable: true, example: 1024 },
      height: { type: 'integer', nullable: true, example: 1024 },
      replacedUrl: { type: 'string', nullable: true, format: 'uri' },
    },
  },

  CloudinaryFileInfoResponse: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        format: 'uri',
        example: 'https://res.cloudinary.com/autonomous/image/upload/v1740000000/autonomous/avatars/a1b2c3d4.webp',
      },
      publicId: { type: 'string', example: 'autonomous/avatars/a1b2c3d4' },
      resourceType: { type: 'string', enum: ['image', 'raw', 'video'], example: 'image' },
      format: { type: 'string', example: 'webp' },
      bytes: { type: 'integer', example: 245760 },
      width: { type: 'integer', nullable: true, example: 1024 },
      height: { type: 'integer', nullable: true, example: 1024 },
      folder: { type: 'string', nullable: true, example: 'autonomous/avatars' },
      createdAt: { type: 'string', format: 'date-time' },
      optimizedUrl: { type: 'string', format: 'uri' },
    },
  },

  CloudinaryDeleteResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: 'Ficheiro removido do Cloudinary com sucesso.' },
      deleted: { type: 'boolean', example: true },
      result: { type: 'string', example: 'ok' },
      publicId: { type: 'string', nullable: true, example: 'autonomous/avatars/a1b2c3d4' },
      resourceType: {
        type: 'string',
        nullable: true,
        enum: ['image', 'raw', 'video'],
        example: 'image',
      },
    },
  },

  ObservabilityMetricsResponse: {
    type: 'object',
    properties: {
      runtime: {
        type: 'object',
        properties: {
          startedAt: { type: 'string', format: 'date-time' },
          uptimeSeconds: { type: 'integer', example: 3600 },
          http: {
            type: 'object',
            properties: {
              totalRequests: { type: 'integer', example: 4250 },
              status2xx: { type: 'integer', example: 4120 },
              status3xx: { type: 'integer', example: 10 },
              status4xx: { type: 'integer', example: 115 },
              status5xx: { type: 'integer', example: 5 },
              errorRatePct: { type: 'number', example: 0.12 },
              latencyMs: {
                type: 'object',
                properties: {
                  avg: { type: 'number', example: 42.5 },
                  p50: { type: 'number', example: 31.2 },
                  p95: { type: 'number', example: 148.6 },
                  p99: { type: 'number', example: 295.1 },
                  max: { type: 'number', example: 612.0 },
                },
              },
              slowestRoutes: { type: 'array', items: { type: 'object', additionalProperties: true } },
              topErrorRoutes: { type: 'array', items: { type: 'object', additionalProperties: true } },
            },
          },
          process: {
            type: 'object',
            properties: {
              rssMb: { type: 'number', example: 142.8 },
              heapUsedMb: { type: 'number', example: 84.3 },
              heapTotalMb: { type: 'number', example: 112.0 },
              eventLoopLagP95Ms: { type: 'number', example: 2.1 },
              eventLoopLagMaxMs: { type: 'number', example: 14.5 },
            },
          },
        },
      },
      queues: { $ref: '#/components/schemas/QueuesHealthResponse' },
    },
  },

  BusinessMetricsResponse: {
    type: 'object',
    properties: {
      generatedAt: { type: 'string', format: 'date-time' },
      cached: { type: 'boolean', example: false },
      requestsPerHour: {
        type: 'object',
        properties: {
          last1h: { type: 'integer', example: 48 },
          avgPerHour24h: { type: 'number', example: 34.5 },
          totalLast24h: { type: 'integer', example: 828 },
          hourlySeries24h: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                hour: { type: 'string', format: 'date-time' },
                count: { type: 'integer', example: 36 },
              },
            },
          },
        },
      },
      completionRate: {
        type: 'object',
        properties: {
          last24hPct: { type: 'number', example: 88.5 },
          last7dPct: { type: 'number', example: 86.2 },
          last30dPct: { type: 'number', example: 85.9 },
          cancellationRate24hPct: { type: 'number', example: 8.1 },
          cancellationRate30dPct: { type: 'number', example: 9.4 },
        },
      },
      activePipeline: {
        type: 'object',
        properties: {
          pending: { type: 'integer', example: 14 },
          quoted: { type: 'integer', example: 6 },
          accepted: { type: 'integer', example: 22 },
          completed24h: { type: 'integer', example: 610 },
          cancelled24h: { type: 'integer', example: 45 },
          avgAcceptanceMinutes24h: { type: 'number', example: 4.8 },
        },
      },
      payments: {
        type: 'object',
        properties: {
          succeeded24h: { type: 'integer', example: 590 },
          failed24h: { type: 'integer', example: 12 },
          pendingNow: { type: 'integer', example: 9 },
          successRate24hPct: { type: 'number', example: 98.01 },
          gmv24hAoa: { type: 'number', example: 11210000 },
          volumePerHourAoa: { type: 'number', example: 467083.33 },
        },
      },
      supplyAndHealth: {
        type: 'object',
        properties: {
          availableProvidersNow: { type: 'integer', example: 134 },
          openDisputesCount: { type: 'integer', example: 2 },
        },
      },
    },
  },

  QueuesHealthResponse: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['up', 'down'], example: 'up' },
      hasDelayedQueues: { type: 'boolean', example: false },
      totals: {
        type: 'object',
        properties: {
          waiting: { type: 'integer', example: 2 },
          active: { type: 'integer', example: 1 },
          failed: { type: 'integer', example: 0 },
          delayed: { type: 'integer', example: 3 },
          backlog: { type: 'integer', example: 5 },
        },
      },
      queues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              enum: ['notifications', 'payments', 'matching', 'payment-reconciliation'],
            },
            waiting: { type: 'integer', example: 0 },
            active: { type: 'integer', example: 0 },
            completed: { type: 'integer', example: 120 },
            failed: { type: 'integer', example: 0 },
            delayed: { type: 'integer', example: 1 },
            paused: { type: 'integer', example: 0 },
            backlog: { type: 'integer', example: 1 },
            oldestWaitingAgeMs: { type: 'integer', example: 0 },
            delayedAlert: { type: 'boolean', example: false },
          },
        },
      },
    },
  },

  QueueRetryResponse: {
    type: 'object',
    properties: {
      message: { type: 'string', example: '3 job(s) falhado(s) reenfileirado(s) na fila "payments".' },
      queue: {
        type: 'string',
        enum: ['notifications', 'payments', 'matching', 'payment-reconciliation'],
        example: 'payments',
      },
      retried: { type: 'integer', example: 3 },
    },
  },

  AlertsReportResponse: {
    type: 'object',
    properties: {
      evaluatedAt: { type: 'string', format: 'date-time' },
      status: { type: 'string', enum: ['ok', 'warning', 'critical'], example: 'ok' },
      activeAlerts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            code: { type: 'string', example: 'HIGH_LATENCY_P95' },
            severity: { type: 'string', enum: ['warning', 'critical'] },
            title: { type: 'string' },
            message: { type: 'string' },
            metricValue: { type: 'number' },
            threshold: { type: 'number' },
            queueName: { type: 'string', nullable: true },
            triggeredAt: { type: 'string', format: 'date-time' },
          },
        },
      },
      recentHistory: { type: 'array', items: { type: 'object', additionalProperties: true } },
      thresholds: {
        type: 'object',
        properties: {
          errorRatePct: { type: 'number', example: 5 },
          latencyP95Ms: { type: 'number', example: 1000 },
          queueBacklog: { type: 'integer', example: 50 },
          queueMaxWaitMs: { type: 'integer', example: 60000 },
          queueFailed: { type: 'integer', example: 10 },
          memoryRssMb: { type: 'integer', example: 1024 },
        },
      },
    },
  },

  ApplicationDashboardResponse: {
    type: 'object',
    properties: {
      generatedAt: { type: 'string', format: 'date-time' },
      throughput: {
        type: 'object',
        properties: {
          rpsLast60s: { type: 'number', example: 42.5 },
          requestsLast60s: { type: 'integer', example: 2550 },
          avgRpsSinceStart: { type: 'number', example: 18.2 },
        },
      },
      errorRatePct: { type: 'number', example: 0.15 },
      latencyMs: { type: 'object', additionalProperties: true },
      routes: { type: 'array', items: { type: 'object', additionalProperties: true } },
      slowestRoutes: { type: 'array', items: { type: 'object', additionalProperties: true } },
      topErrorRoutes: { type: 'array', items: { type: 'object', additionalProperties: true } },
      prisma: { type: 'object', additionalProperties: true },
      process: { type: 'object', additionalProperties: true },
      queues: { $ref: '#/components/schemas/QueuesHealthResponse' },
      alerts: { type: 'object', additionalProperties: true },
      businessSummary: { type: 'object', additionalProperties: true },
    },
  },

  ProfilingReportResponse: {
    type: 'object',
    properties: {
      generatedAt: { type: 'string', format: 'date-time' },
      groups: {
        type: 'object',
        properties: {
          payments: { type: 'object', additionalProperties: true },
          matching: { type: 'object', additionalProperties: true },
          payouts: { type: 'object', additionalProperties: true },
        },
      },
      recentSlowestTraces: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            group: { type: 'string', enum: ['payments', 'matching', 'payouts'] },
            route: { type: 'string', example: 'POST /payments' },
            statusCode: { type: 'integer', example: 201 },
            totalMs: { type: 'number', example: 320.4 },
            dbMs: { type: 'number', example: 45.2 },
            dbQueries: { type: 'integer', example: 4 },
            appAndExternalMs: { type: 'number', example: 275.2 },
            dbSharePct: { type: 'number', example: 14.11 },
            bottleneck: { type: 'string', enum: ['database', 'external_io_or_cpu', 'balanced'] },
            requestId: { type: 'string' },
            tenantId: { type: 'string' },
            traceId: { type: 'string', nullable: true },
          },
        },
      },
    },
  },

  TerminusHealthResponse: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['ok', 'error', 'shutting_down'], example: 'ok' },
      info: { type: 'object', additionalProperties: true },
      error: { type: 'object', additionalProperties: true },
      details: {
        type: 'object',
        properties: {
          database: { type: 'object', additionalProperties: true },
          redis: { type: 'object', additionalProperties: true },
          queues: { type: 'object', additionalProperties: true },
          external_gateways: { type: 'object', additionalProperties: true },
          memory_heap: { type: 'object', additionalProperties: true },
          memory_rss: { type: 'object', additionalProperties: true },
        },
      },
    },
  },

  SecretsRotationStatusResponse: {
    type: 'object',
    properties: {
      evaluatedAt: { type: 'string', format: 'date-time' },
      policyMaxAgeDays: { type: 'integer', example: 90 },
      secretFilesSupported: { type: 'boolean', example: true },
      anyRotationDue: { type: 'boolean', example: false },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', example: 'JWT_SECRET' },
            configured: { type: 'boolean', example: true },
            dualKeyGraceActive: { type: 'boolean', example: false },
            rotatedAt: { type: 'string', format: 'date-time', nullable: true },
            ageDays: { type: 'integer', nullable: true, example: 12 },
            maxAgeDays: { type: 'integer', example: 90 },
            rotationDue: { type: 'boolean', example: false },
          },
        },
      },
      zeroDowntimeProcedure: { type: 'array', items: { type: 'string' } },
    },
  },

  SecretCandidateResponse: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['jwt', 'api_access_token', 'webhook_secret', 'encryption_key'] },
      targetEnvVar: { type: 'string', example: 'JWT_SECRET' },
      previousEnvVar: { type: 'string', example: 'JWT_SECRET_PREVIOUS' },
      rotatedAt: { type: 'string', format: 'date-time' },
      candidate: { type: 'string', example: 'aut_jwt_...' },
      warning: { type: 'string' },
    },
  },

  ReconciliationRunResponse: {
    type: 'object',
    properties: {
      run: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          triggeredBy: { type: 'string', example: 'scheduler' },
          scope: { type: 'string', enum: ['full', 'gateway', 'wallets', 'webhooks'] },
          status: {
            type: 'string',
            enum: ['running', 'completed', 'completed_with_discrepancies', 'failed'],
          },
          paymentsChecked: { type: 'integer', example: 120 },
          gatewayMatched: { type: 'integer', example: 118 },
          walletsChecked: { type: 'integer', example: 45 },
          webhooksReprocessed: { type: 'integer', example: 2 },
          discrepanciesFound: { type: 'integer', example: 2 },
          totalDiscrepancyAmount: { type: 'integer', example: 15000 },
          startedAt: { type: 'string', format: 'date-time' },
          completedAt: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      discrepancies: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },

  ReconciliationExecutiveReportResponse: {
    type: 'object',
    properties: {
      generatedAt: { type: 'string', format: 'date-time' },
      currency: { type: 'string', example: 'AOA' },
      overview: {
        type: 'object',
        properties: {
          openDiscrepanciesCount: { type: 'integer', example: 2 },
          openExposureAoa: { type: 'integer', example: 15000 },
          totalAdjustmentsRecorded: { type: 'integer', example: 4 },
          recentAdjustmentsNetDeltaAoa: { type: 'integer', example: 5000 },
          discrepanciesByStatus: { type: 'array', items: { type: 'object', additionalProperties: true } },
          openByCategory: { type: 'array', items: { type: 'object', additionalProperties: true } },
          webhooks: { type: 'object', additionalProperties: { type: 'integer' } },
        },
      },
      recentRuns: { type: 'array', items: { type: 'object', additionalProperties: true } },
      openDiscrepancies: { type: 'array', items: { type: 'object', additionalProperties: true } },
      adjustmentHistory: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },

  ReconciliationAdjustmentResultResponse: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        example: 'Ajuste de reconciliação aplicado e registado na trilha de auditoria com sucesso.',
      },
      adjustment: { type: 'object', additionalProperties: true },
      discrepancy: { type: 'object', additionalProperties: true },
    },
  },

  WebhookReplayResponse: {
    type: 'object',
    properties: {
      checked: { type: 'integer', example: 3 },
      replayed: { type: 'integer', example: 3 },
      failed: { type: 'integer', example: 0 },
      results: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },

  ReadinessResponse: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['ready', 'ready_degraded', 'not_ready'], example: 'ready' },
      ready: { type: 'boolean', example: true },
      fullyHealthy: { type: 'boolean', example: true },
      checks: {
        type: 'object',
        properties: {
          database: {
            type: 'object',
            properties: { status: { type: 'string', example: 'up' }, latencyMs: { type: 'integer', example: 4 } },
          },
          redis: {
            type: 'object',
            properties: { status: { type: 'string', example: 'up' }, latencyMs: { type: 'integer', example: 2 } },
          },
          queues: {
            type: 'object',
            properties: { status: { type: 'string', example: 'up' } },
          },
        },
      },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },
};
