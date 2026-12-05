# Arquitectura da Plataforma — Autonomous API

Este documento descreve a arquitectura técnica, fronteiras de módulos, fluxos críticos de negócio, modelo de segurança e decisões operacionais da **Autonomous API** (NestJS + TypeScript + Prisma 7 + PostgreSQL + Redis/BullMQ + Socket.IO).

---

## 1. Visão Geral e Estilo Arquitectural

A API adopta um **Monólito Modular em Camadas** (*Layered Modular Monolith*):

```mermaid
flowchart TD
    Client["Apps Mobile / Web / Painel Admin"]
    HTTP["NestJS HTTP + Socket.IO (/chat)"]
    Pipes["Global ValidationPipe + Guards (JWT, RBAC, Throttler)"]
    Controllers["Controllers (21 Controllers REST + Gateway WS)"]
    Services["Domain Services (Regras de Negócio & Orquestração)"]
    Repos["Repositories (Acesso Isolado a Dados)"]
    Prisma["Prisma 7 (@prisma/adapter-pg)"]
    PG[("PostgreSQL")]
    Redis[("Redis (Cache, OTP, Cooldowns, Rate Limit)")]
    Queues["BullMQ Workers (Notificações, Reconciliação)"]
    Ext["Adapters Externos (GPAY/Multicaixa, SMS, Email, Push FCM, Uploads)"]

    Client --> HTTP
    HTTP --> Pipes
    Pipes --> Controllers
    Controllers --> Services
    Services --> Repos
    Services --> Redis
    Services --> Queues
    Services --> Ext
    Repos --> Prisma
    Prisma --> PG
    Queues --> Redis
```

### Invariantes de Camadas
1. **Controllers**: Recebem pedidos HTTP, validam DTOs (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`), aplicam guards (`JwtAuthGuard`, `RolesGuard`, `@RequirePermission`, `@Throttle`) e delegam ao `Service`.
2. **Services**: Implementam regras de domínio, validações cruzadas, orquestração antifraude, auditoria (`AuditService` + `FinancialAuditService`) e disparo de notificações.
3. **Repositories**: Encapsulam todas as queries Prisma e transações atómicas (`prisma.$transaction`), garantindo isolação e testabilidade unitária/integração.
4. **Infra & Transversal (`src/infra`, `src/common`)**: Prisma 7, Redis, BullMQ, upload seguro de imagens/documentos, logging JSON estruturado com `X-Request-Id` e filtro global de exceções (`GlobalExceptionFilter`).

---

## 2. Mapa de Módulos de Domínio

| Módulo (`src/modules/`) | Responsabilidade Principal |
|---|---|
| `auth` | Registo (cliente/prestador), ativação OTP (SMS/Email), login, 2FA (TOTP), Google OAuth, rotação de refresh token, revogação de sessões em Redis |
| `users` | Perfil (`/users/me`), alteração de palavra-passe, moradas guardadas (`UserAddressesService`), prestadores favoritos (`FavoritesService`) |
| `service-category` | CRUD de categorias e subcategorias de serviço com preços base sugeridos, pesquisa e filtros |
| `providers` | Descoberta combinada (categoria + avaliação + preço + área), catálogo, onboarding, portfólio, certificados, agenda de disponibilidade, selos/métricas e verificação documental |
| `bookings` | Solicitação direta, auto-matching estilo Yango, pedidos urgentes/emergência, orçamento/confirmação, reagendamento, bloqueio automático de agenda e reputação algorítmica do cliente |
| `chat` | Chat temporário em tempo real (REST + Socket.IO `/chat`), envio de imagens, soft-delete automático pós-conclusão e moderação/flagging administrativo |
| `reviews` | Avaliações 0–5 de prestadores, cálculo de média ponderada, avaliação algorítmica de clientes e moderação/denúncias |
| `payments` | Escrow, múltiplos métodos (carteira, cartão, GPAY/Multicaixa, transferência), webhook HMAC-SHA256, cálculo automático de comissão (10%), cupões promocionais e faturação automática |
| `wallet` | Saldo disponível/retido, resumo financeiro pessoal, carregamento (top-up), extrato unificado e transferências internas entre carteiras |
| `cards` & `virtual-card` | Cartão virtual automático pós-registo, consulta mascarada, bloqueio/desbloqueio admin, limites de utilização, carregamentos (transferência/Multicaixa), webhook e limites AML |
| `withdrawals` | Pedidos de saque, validação e encriptação de IBAN, limites diários/mensais e aprovação automática vs. manual |
| `refunds` | Reembolso total/parcial, aprovação automática (escrow simples) vs. manual (disputas) e reversão proporcional da comissão da plataforma |
| `disputes` | Abertura de disputas, evidências (fotos, documentos, mensagens de chat), estados (`open`, `in_review`, `escalated`, `resolved`) e mediação com liquidação financeira |
| `notifications` | Central in-app, push (FCM), email e SMS para eventos críticos + lembretes agendados |
| `admin` | Gestão de contas e prestadores, verificação documental, dashboard executivo, audit logs e RBAC multi-nível |
| `finance` | Dashboard financeiro em tempo real, receitas/comissões, volume por período, saques, reembolsos, conciliação, projeções por categoria/região e exportação CSV/Excel/PDF |
| `security` | **Antifraude** (validação BI/NIF, detecção multi-conta dispositivo/IP, limites de abuso), **Ledger Financeiro Imutável SHA-256** (`FinancialAuditLog`) e **Retenção/Conformidade Legal** (Lei n.º 22/11) |
| `audit` | Auditoria geral resiliente (`AuditLog`) para todas as acções sensíveis da plataforma |
| `worker` | Workers BullMQ para processamento assíncrono de notificações e reconciliação periódica de pagamentos |

---

## 3. Fluxos Críticos

### 3.1. Matching, Orçamentação, Agenda e Chat Temporário

```mermaid
sequenceDiagram
    participant C as Cliente
    participant API as BookingsService
    participant AF as AntiFraudService
    participant Chat as ChatRepository
    participant P as Prestador

    C->>API: POST /requests/auto-match (ou /urgent)
    API->>AF: assertCanCreateBooking (cooldown + limites hora/dia)
    AF-->>API: OK
    API->>API: Seleciona melhor prestador sem conflito de agenda
    API->>API: Bloqueia slot na agenda (upsertBookingSlot)
    API->>Chat: Cria sala temporária de chat
    API-->>P: Notifica novo pedido + reputação do cliente
    P->>API: POST /requests/:id/quote (orçamento detalhado)
    C->>API: PATCH /requests/:id/confirm-quote
    API-->>API: Estado = accepted, agreedAmount definido
    P->>API: PATCH /requests/:id/complete
    API->>Chat: Soft-delete do chat para cliente/prestador (mantido p/ Admin)
    API->>API: Recalcula reputação algorítmica do cliente
```

### 3.2. Pagamento, Escrow, Comissão, Reembolso e Auditoria SHA-256

```mermaid
sequenceDiagram
    participant C as Cliente
    participant Pay as PaymentsService
    participant Ref as RefundsService
    participant FA as FinancialAuditService
    participant W as Carteiras (Escrow)

    C->>Pay: POST /payments (wallet/card/gpay + couponCode opcional)
    Pay->>W: Debita cliente e retém valor em escrow (status: held)
    Pay->>Pay: Calcula comissão plataforma (10%) + providerNet + fatura automática
    Pay->>FA: Regista payment_created (SHA-256 encadeado)
    alt Serviço concluído com sucesso
        C->>Pay: POST /payments/:id/release
        Pay->>W: Credita providerNet ao saldo disponível do prestador
        Pay->>FA: Regista payment_released (encadeado ao hash anterior)
    else Reembolso total ou parcial
        C->>Ref: POST /refunds
        Ref->>W: Reembolsa carteira do cliente e reverte comissão proporcional
        Ref->>FA: Regista refund_processed (encadeado ao hash anterior)
    end
```

### 3.3. Disputas, Evidências e Mediação Administrativa

```mermaid
stateDiagram-v2
    [*] --> open: Cliente ou Prestador abre disputa (POST /disputes)
    open --> in_review: Suporte/Admin assume análise (PATCH /disputes/:id/status)
    in_review --> escalated: Escalada para nível superior
    in_review --> resolved: Mediação final (POST /disputes/:id/resolve)
    escalated --> resolved: Decisão final (reembolso total/parcial, libertação ou arquivamento)
    resolved --> [*]
```

---

## 4. Segurança, RBAC e Conformidade Legal

### 4.1. Matriz de Papéis e Permissões (`src/common/types/permission.enum.ts`)
- **`CLIENT`**: Solicitar/agendar serviços, pagar, avaliar prestadores, abrir disputas, gerir moradas/favoritos e carteira própria.
- **`PROVIDER`**: Gerir catálogo/agenda, aceitar/orçamentar/concluir serviços, solicitar saques e responder a disputas.
- **`SUPPORT`**: Moderar chat/avaliações, gerir disputas (`open` → `in_review` → `escalated` → `resolved`) e consultar utilizadores/alertas antifraude.
- **`FINANCIAL`**: Gerir saques, reembolsos, relatórios contabilísticos, conciliação, exportação CSV/Excel/PDF e verificação do `FinancialAuditLog`.
- **`ADMIN`**: Gestão operacional de utilizadores, prestadores, categorias, cupões, bloqueio de cartões virtuais e revisão antifraude.
- **`SUPER_ADMIN`**: Controlo total, incluindo promoção/alteração de níveis administrativos e execução de políticas de eliminação/expurgo de dados.

### 4.2. Criptografia & Integridade
- **Criptografia em repouso (AES-256-GCM)**: Documentos de identidade (BI/NIF), documentos de verificação de prestadores e IBAN de saques são cifrados com IV aleatório (`enc:v1:<iv>:<tag>:<ciphertext>`) usando `DATA_ENCRYPTION_KEY`.
- **Blind Index (HMAC-SHA256)**: `identityDocHash` permite unicidade e detecção de contas duplicadas sem expor o número do documento em texto claro.
- **Tamper-Evident Financial Ledger**: Cada movimento financeiro em `FinancialAuditLog` calcula `entryHash = SHA256(previousHash + payload)`, permitindo verificação determinística da cadeia via `GET /security/financial-audit/verify`.
- **Conformidade (Lei n.º 22/11 — Protecção de Dados Pessoais de Angola)**:
  - Portabilidade (`GET /security/privacy/my-data`) e pedido de eliminação/anonimização (`POST /security/privacy/deletion-request`), bloqueado automaticamente se existir escrow retido ou disputa aberta.
  - Retenção fiscal obrigatória de 5 anos para registos financeiros anonimizados; expurgo automático configurável para chats expirados sem disputa, notificações antigas e sinais de dispositivo.
