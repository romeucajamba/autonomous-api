import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { env } from './env.config.js';
import { enrichOpenApiDocument } from './swagger-enrichment.js';

export const SWAGGER_TAGS: ReadonlyArray<{ name: string; description: string }> = [
  {
    name: 'Autenticação & Sessões',
    description:
      'Registo de clientes e prestadores (com validação antifraude BI/NIF), ativação OTP, login, 2FA (TOTP), Google OAuth, renovação de tokens (refresh), recuperação de palavra-passe e encerramento de sessão',
  },
  {
    name: 'Utilizadores & Perfis',
    description:
      'Consulta e atualização de dados de conta e perfil (/users/me), alteração de palavra-passe, moradas guardadas e prestadores favoritos',
  },
  {
    name: 'Categorias de Serviços',
    description:
      'CRUD de categorias e subcategorias de serviços com preços base sugeridos, pesquisa e filtragem',
  },
  {
    name: 'Catálogo & Serviços',
    description:
      'Gestão de serviços específicos publicados por prestadores e consultados por clientes e administradores',
  },
  {
    name: 'Prestadores & Descoberta',
    description:
      'Pesquisa e filtragem combinada de prestadores (categoria, avaliação, preço, área), onboarding, portfólio, certificados, agenda de disponibilidade e verificação documental',
  },
  {
    name: 'Solicitações de Serviços (Bookings)',
    description:
      'Criação de pedidos (direto, auto-match e urgente/emergência), aceitação/recusa, orçamentação, confirmação de orçamento, agendamento, reagendamento, cancelamento com reputação algorítmica e conclusão',
  },
  {
    name: 'Chat Temporário & Mensagens',
    description:
      'Comunicação temporária em tempo real (REST + Socket.IO /chat) entre cliente e prestador com envio de imagens, soft-delete automático pós-serviço e moderação/flagging administrativo',
  },
  {
    name: 'Avaliações & Reputação (Estilo Yango)',
    description:
      'Avaliação do prestador pelo cliente (0–5), avaliação algorítmica de reputação do cliente, cálculo de médias ponderadas e moderação/denúncia de avaliações',
  },
  {
    name: 'Pagamentos, Cupões & Faturação',
    description:
      'Dois métodos oficiais de pagamento via GpayGo (1: carregamento de cartão virtual >= 100 AOA + pagamento por saldo digital; 2: referência GpayGo gerada pelo prestador), webhook unificado (original_amount + transaction_id + referenceNumber), cupões promocionais e faturação automática',
  },
  {
    name: 'Carteira Digital (Wallet)',
    description:
      'Consulta de saldo disponível/retido, resumo financeiro pessoal, carregamento (top-up), extrato unificado e transferências internas entre carteiras',
  },
  {
    name: 'Cartões & Carteira',
    description:
      'Gestão de cartões/carteiras associadas aos utilizadores (criação automática no registo, listagem, atualização e remoção)',
  },
  {
    name: 'Cartão Virtual & Carregamentos',
    description:
      'Cartão virtual automático, consulta mascarada, bloqueio/desbloqueio administrativo, limites de utilização, carregamentos (transferência/Multicaixa), webhook automático e limites AML',
  },
  {
    name: 'Saques (Withdrawals)',
    description:
      'Pedidos de levantamento pelo prestador, validação e encriptação de IBAN, limites diários/mensais, aprovação automática ou manual e liquidação financeira',
  },
  {
    name: 'Reembolsos (Refunds)',
    description:
      'Pedidos de reembolso parcial ou total, fluxo de aprovação automático/manual, reversão proporcional de comissão da plataforma e histórico completo',
  },
  {
    name: 'Disputas & Resolução de Conflitos',
    description:
      'Abertura de disputas por cliente ou prestador, envio de evidências (fotos/mensagens), estados (aberta, em análise, escalada, resolvida) e mediação/decisão administrativa',
  },
  {
    name: 'Notificações & Push',
    description:
      'Central de notificações in-app, notificações push (FCM/dispositivos), email e SMS para ações críticas',
  },
  {
    name: 'Administração - Gestão de Contas',
    description:
      'Gestão de contas (criar, listar, suspender, verificar, eliminar) e controlo granular de permissões por nível administrativo (SUPER_ADMIN, ADMIN, SUPPORT, FINANCIAL)',
  },
  {
    name: 'Administração - Prestadores & Painel',
    description:
      'Dashboard executivo de visão geral, aprovação/suspensão de prestadores, verificação de documentos e consulta de logs de auditoria administrativa',
  },
  {
    name: 'Contabilidade & Finanças',
    description:
      'Dashboard financeiro em tempo real, receitas/comissões, volume por período, saques, reembolsos, conciliação financeira, projeções por categoria/região e exportação CSV/Excel/PDF',
  },
  {
    name: 'Segurança, Antifraude & Conformidade',
    description:
      'Alertas antifraude (identidade duplicada, multi-conta por dispositivo/IP, abuso de pedidos), ledger financeiro imutável com hash-chain SHA-256, política de retenção e conformidade legal (Lei n.º 22/11)',
  },
  {
    name: 'Ficheiros & Media (Cloudinary)',
    description:
      'Upload (guardar), leitura de metadados, substituição (alterar) e remoção (apagar) de imagens e documentos no Cloudinary via Multer, devolvendo URLs seguras para persistência na base de dados',
  },
  {
    name: 'Observabilidade & Infra-estrutura',
    description:
      'Monitorização em tempo real (latência p50/p95/p99, taxa de erro, event loop, exportação Prometheus), alertas operacionais, filas assíncronas BullMQ (notificações, pagamentos, matching, reconciliação) e métricas de negócio (pedidos/hora, taxa de conclusão)',
  },
  {
    name: 'Saúde do Sistema',
    description:
      'Verificação de conectividade e estado dos serviços dependentes (PostgreSQL e Redis)',
  },
];

export function buildSwaggerConfig() {
  const builder = new DocumentBuilder()
    .setTitle('Autonomous API')
    .setDescription(
      [
        'API REST e WebSocket da plataforma **Autonomous** para contratação de prestadores de serviços em Angola (canalização, electricidade, estuque, etc.).',
        '',
        '### Autenticação & Protecção de Acesso da API (Frontend & Mobile)',
        '- **Passo 1 — Acesso Global à API (Obrigatório em todas as rotas)**: Envie o token/hash forte (`API_ACCESS_TOKEN` do `.env`) como Bearer em `Authorization: Bearer <API_ACCESS_TOKEN>` (para endpoints públicos como `/auth/login`, `/auth/register`, `/service-categories`, `/providers`, `/api/health`) **OU** no cabeçalho dedicado `X-API-Access-Token: Bearer <API_ACCESS_TOKEN>`.',
        '- **Passo 2 — Sessão de Utilizador (Endpoints Protegidos)**: Após login (`POST /auth/login`), utilize `Authorization: Bearer <accessToken>` (JWT). Pode enviar `X-API-Access-Token: Bearer <API_ACCESS_TOKEN>` em conjunto em todas as chamadas do cliente HTTP (Axios/Fetch/Dio).',
        '- No Swagger UI, clique em **Authorize** para configurar **JWT-auth** (Bearer) e/ou **API-Access-Token** (`X-API-Access-Token`) — ficam guardados automaticamente entre testes.',
        '- Envie opcionalmente `X-Device-Fingerprint` nos endpoints de registo e login para análise antifraude de dispositivo.',
        '- Todas as respostas devolvem `X-Request-Id` para correlação de logs e suporte.',
        '',
        '### Controlo de Acessos (RBAC)',
        '- Perfis de utilizador: `CLIENT`, `PROVIDER`, `SUPPORT`, `FINANCIAL`, `ADMIN`, `SUPER_ADMIN`.',
        '',
        '### Especificação OpenAPI & Exportação para Postman',
        `- **Download JSON (importar no Postman)**: [Descarregar autonomous-api-openapi.json](/${env.SWAGGER_PATH}/export.json)`,
        `- **URL JSON (Postman → Import → Link)**: \`/${env.SWAGGER_PATH}-json\` ou \`/${env.SWAGGER_PATH}/openapi.json\``,
        `- **YAML**: \`/${env.SWAGGER_PATH}-yaml\``,
      ].join('\n'),
    )
    .setVersion('1.0.0')
    .setContact('Equipa de Engenharia Autonomous', 'https://autonomous.ao', 'engenharia@autonomous.ao')
    .setLicense('Proprietary', 'https://autonomous.ao/terms')
    .addServer(env.APP_URL || `http://localhost:${env.PORT}`, `Servidor (${env.NODE_ENV})`)
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT / API_ACCESS_TOKEN',
        name: 'Authorization',
        description:
          'Token Bearer: introduza o API_ACCESS_TOKEN (para rotas públicas/login/registo) ou o accessToken JWT do utilizador após login.',
        in: 'header',
      },
      'JWT-auth',
    )
    .addApiKey(
      {
        type: 'apiKey',
        name: 'X-API-Access-Token',
        in: 'header',
        description:
          'Token/Hash forte de acesso à API (ex.: Bearer <API_ACCESS_TOKEN>). Permite usar em paralelo com o JWT do utilizador em Authorization.',
      },
      'API-Access-Token',
    );

  for (const tag of SWAGGER_TAGS) {
    builder.addTag(tag.name, tag.description);
  }

  return builder.build();
}

export function setupSwagger(app: INestApplication): void {
  const swaggerPath = env.SWAGGER_PATH || 'api/docs';
  const config = buildSwaggerConfig();
  const document = enrichOpenApiDocument(
    SwaggerModule.createDocument(app, config, {
      deepScanRoutes: true,
    }),
  );

  // Garante que o Swagger UI envia o Bearer Token / API-Access-Token em TODAS as rotas (incluindo públicas)
  document.security = [{ 'JWT-auth': [] }, { 'API-Access-Token': [] }];

  const cleanPath = swaggerPath.replace(/^\/+|\/+$/g, '');
  const httpAdapter = app.getHttpAdapter();
  const expressApp = httpAdapter?.getInstance?.();

  if (expressApp && typeof expressApp.get === 'function') {
    const serializedJson = JSON.stringify(document, null, 2);

    // Rota de download directo (.json) pronto para importar no Postman (Import -> Files)
    expressApp.get(`/${cleanPath}/export.json`, (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="autonomous-api-openapi.json"',
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(serializedJson);
    });

    // Alias amigável JSON inline (Postman -> Import -> Link)
    expressApp.get(`/${cleanPath}/openapi.json`, (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(serializedJson);
    });
  }

  SwaggerModule.setup(cleanPath, app, document, {
    jsonDocumentUrl: `${cleanPath}-json`,
    yamlDocumentUrl: `${cleanPath}-yaml`,
    swaggerOptions: {
      persistAuthorization: true,
      filter: true,
      displayRequestDuration: true,
      docExpansion: 'list',
      defaultModelsExpandDepth: 2,
      defaultModelExpandDepth: 2,
      tagsSorter: 'alpha',
      operationsSorter: 'alpha',
    },
    customSiteTitle: 'Autonomous API — OpenAPI 3.0 Documentation',
  });
}
