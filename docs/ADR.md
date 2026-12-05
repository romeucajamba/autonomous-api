# Registos de Decisões Arquitecturais (ADRs)

Este ficheiro documenta as principais decisões técnicas tomadas na **Autonomous API**, o contexto de cada escolha, as alternativas consideradas e as consequências operacionais.

---

## ADR-001: Monólito Modular em NestJS com Padrão Repository

- **Estado**: Aceite
- **Contexto**: A plataforma cobre múltiplos domínios acoplados por transações financeiras e estados partilhados (bookings ↔ escrow ↔ chat ↔ disputas ↔ auditoria).
- **Decisão**: Estruturar a aplicação como um **monólito modular** em NestJS (`src/modules/<domínio>`), impondo separação estrita `Controller → Service → Repository`.
- **Alternativas consideradas**: Microsserviços distribuídos (rejeitado pela sobrecarga de sagas distribuídas, latência de rede e complexidade de deploy para a fase atual).
- **Consequências**:
  - Transações ACID nativas em PostgreSQL para escrow, carteira e reembolsos.
  - Módulos desacoplados por interfaces/repositories, permitindo extrair módulos de alto volume no futuro se necessário.
  - Testes unitários e de integração rápidos e determinísticos.

---

## ADR-002: Prisma 7 com Driver Adapter `@prisma/adapter-pg` e ESM Nativo

- **Estado**: Aceite
- **Contexto**: O projecto usa Node.js 22+ com `"type": "module"` (ESM) e Prisma ORM 7.
- **Decisão**: Utilizar o gerador `prisma-client` para `src/generated/prisma` acoplado ao `@prisma/adapter-pg` e pool `pg`, mantendo configuração em `prisma.config.ts`.
- **Consequências**:
  - Imports relativos internos em TypeScript devem usar extensão `.js` (ex.: `import { env } from './env.config.js';`).
  - Melhor controlo do pool de ligações PostgreSQL e *graceful shutdown* controlado no `PrismaService`.
  - Após qualquer alteração em `prisma/schema.prisma`, é obrigatório executar `pnpm exec prisma generate`.

---

## ADR-003: Modelo de Escrow, Comissão de 10% e Absorção de Cupões pela Plataforma

- **Estado**: Aceite
- **Contexto**: Em marketplaces de serviços presenciais, é necessário proteger tanto o cliente (contra não-entrega) quanto o prestador (contra falta de pagamento).
- **Decisão**:
  - Todo pagamento confirmado entra inicialmente em `escrowStatus = 'held'`.
  - A comissão da plataforma (`10%`) incide sobre o valor acordado (`agreedAmount`).
  - Descontos promocionais por cupão são absorvidos pela margem da plataforma, preservando o valor líquido (`providerNet`) do prestador.
  - Em caso de reembolso total ou parcial, a comissão da plataforma é revertida proporcionalmente (`platformFeeReversed`).
- **Consequências**:
  - Previsibilidade financeira para prestadores e conformidade contabilística nos relatórios de conciliação (`FinanceModule`).

---

## ADR-004: Chat Temporário com Soft-Delete para Utilizadores e Retenção para Auditoria/Disputas

- **Estado**: Aceite
- **Contexto**: As conversas entre cliente e prestador devem desaparecer após a conclusão do serviço por privacidade, mas disputas e moderação exigem histórico verificável.
- **Decisão**: Ao concluir um serviço (`completeRequest`), a sala de chat sofre *soft-delete* (oculta para cliente e prestador), permanecendo acessível apenas a administradores/suporte até ao fim da janela legal de retenção (`DATA_RETENTION_CHAT_DAYS`, padrão 90 dias) — e nunca é purgada enquanto houver disputa aberta associada ao pedido.
- **Consequências**:
  - Equilíbrio entre privacidade do utilizador e rastreabilidade em casos de conflito ou abuso.

---

## ADR-005: Criptografia AES-256-GCM, Blind Index HMAC e Ledger Financeiro Hash-Chained

- **Estado**: Aceite
- **Contexto**: Dados sensíveis (BI, NIF, documentos de verificação, IBAN) e registos financeiros exigem protecção contra vazamento de base de dados e adulteração silenciosa.
- **Decisão**:
  - Encriptação autenticada **AES-256-GCM** com IV aleatório de 12 bytes (`enc:v1:<iv>:<tag>:<ciphertext>`) via `CryptoUtils.encryptSensitive`.
  - **Blind Index HMAC-SHA256** (`identityDocHash`) para consultas de unicidade de BI/NIF sem desencriptação em massa.
  - **Hash-Chain SHA-256** em `FinancialAuditLog` (`previousHash → entryHash`) com endpoint de verificação de integridade (`GET /security/financial-audit/verify`).
- **Consequências**:
  - `DATA_ENCRYPTION_KEY` deve ser gerida de forma segura e nunca alterada sem plano de rotação/re-encriptação.
  - Campos cifrados e hashes são estritamente removidos de todas as serializações HTTP.

---

## ADR-006: RBAC Multi-Nível com Permissões Granulares

- **Estado**: Aceite
- **Contexto**: Diferentes equipas operacionais (suporte ao cliente, contabilidade/finanças, administração operacional e super-administradores) não devem partilhar privilégios irrestritos.
- **Decisão**: Combinar `@Roles(...)` com `@RequirePermission(...)` avaliados pelo `RolesGuard` sobre o mapa `ROLE_PERMISSIONS` (`SUPER_ADMIN`, `ADMIN`, `SUPPORT`, `FINANCIAL`, `PROVIDER`, `CLIENT`).
- **Consequências**:
  - Princípio do menor privilégio aplicado por endpoint (ex.: `SUPPORT` resolve disputas mas não exporta relatórios financeiros; `FINANCIAL` reconcilia e processa saques mas não altera roles de administradores).

---

## ADR-007: Filas Assíncronas com Redis + BullMQ e Rate Limiting Distribuído

- **Estado**: Aceite
- **Contexto**: Notificações multicanal (push/email/SMS), lembretes de agendamento e reconciliação financeira não podem bloquear requisições HTTP nem perder estado entre múltiplas réplicas.
- **Decisão**: Utilizar **Redis** para armazenamento distribuído de throttler (`RedisThrottlerStorage`), códigos OTP, revogação de sessões JWT, cooldowns antifraude e filas **BullMQ**.
- **Consequências**:
  - Escalabilidade horizontal segura entre réplicas da API.
  - Workers devem manter idempotência em retries e desligar-se graciosamente (`app.enableShutdownHooks()`).

---

## ADR-008: Vitest + Oxlint para Feedback Rápido e Qualidade Contínua

- **Estado**: Aceite
- **Contexto**: Suites extensas de testes em TypeScript/ESM com Jest tradicional tendem a ser lentas e frágeis na resolução de módulos ESM.
- **Decisão**: Adoptar **Vitest 4** (unitários em `src/**/*.spec.ts`, integração HTTP em `test/integration/**/*.integration.spec.ts`) e **Oxlint** com regras `--type-aware`.
- **Consequências**:
  - Execução completa de lint + build + 200+ testes em poucos segundos tanto localmente quanto em CI.
