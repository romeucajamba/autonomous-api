# Relatório Executivo & Guião de Apresentação — Infraestrutura Técnica de Backend (Autonomous API)

**Objectivo:** Apresentação executiva e técnica do estado actual da infraestrutura de backend do **Autonomous** para a reunião de quinta-feira.  
**Data:** Dezembro de 2026  
**Estado Geral:** Pronto para Produção (Build limpo, migrações automáticas validadas na VPS, **43 suites / 273 testes automatizados** a passar, **0 vulnerabilidades High/Critical** e **0 falhas SAST**).

---

## 1. Resumo Executivo (Visão Rápida em 60 Segundos)

O backend da plataforma **Autonomous** foi construído sobre uma arquitectura **modular, resiliente, auditável e preparada para escalar horizontalmente**, sem depender de serviços pagos de monitorização nesta fase inicial:

- **Base sólida e moderna:** Node.js 22 (ESM), TypeScript 6, NestJS 12, PostgreSQL 18 (44 modelos de dados) e Redis 7 + BullMQ 6.
- **Operação Financeira Segura e Sem Custódia Bancária Directa:** Integração oficial com a **GpayGo** (Multicaixa Express / ATM) em **dois métodos de pagamento** (cartão virtual carregável + cobrança directa por referência do prestador), com reconciliação automática horária, idempotência e livro-razão criptográfico imutável (**SHA-256**).
- **Segurança de Nível Bancário (Defesa em Profundidade):** WAF em duas camadas (Nginx + In-App), mitigação DDoS L4/L7, Rate Limiting distribuído via Redis, bloqueio progressivo de contas, desafio anti-bot interno, protecção CSRF, SAST e testes de penetração automatizados no CI.
- **Deploy e Operação Automatizados:** Container Docker multi-stage em VPS/Coolify com execução automática de migrações (`prisma migrate deploy`), observabilidade 100% embutida e plano documentado de Backup & Disaster Recovery.

---

## 2. Ferramentas e Stack Tecnológico (Papel de Cada Peça)

| Camada | Ferramenta / Tecnologia | Versão | Papel na Infraestrutura |
|---|---|---|---|
| **Runtime & Linguagem** | **Node.js (ESM) + TypeScript** | 22 / 6.0 | Execução assíncrona de alta concorrência com tipagem estrita de ponta a ponta. |
| **Framework API** | **NestJS + Express** | 12.0 | Estruturação modular (21 módulos, 24 controllers), injecção de dependências, Guards, Pipes e versionamento (`/v1`, `/v2`). |
| **Base de Dados Principal** | **PostgreSQL + Prisma ORM** | 18 / 7.10 | Persistência relacional transaccional ACID (44 modelos), queries 100% parametrizadas e histórico oficial de migrações. |
| **Cache, Sessões & Filas** | **Redis + ioredis + BullMQ** | 7 / 6.x | Cache de baixa latência, controlo distribuído de rate limit/sessões/WAF e filas assíncronas com retentativas (`notifications`, `payments`, `matching`, `payment-reconciliation`). |
| **Tempo Real** | **Socket.IO** | 4.8 | Comunicação bidireccional instantânea para Chat entre cliente e prestador e eventos em tempo real. |
| **Proxy & Borda (Edge)** | **Nginx** | 1.27 | Reverse proxy, compressão Gzip, protecção anti-Slowloris, rate limit na borda (3 zonas) e WAF nativo em C. |
| **Deploy & Empacotamento** | **Docker (Multi-stage) + Coolify** | Docker 29 | Imagens leves reproduzíveis, rolling updates com healthcheck e execução automática de migrações no arranque. |
| **Pagamentos (Angola)** | **GpayGo (Multicaixa Express / ATM)** | REST + Webhook | Único gateway oficial: geração de Entidade + Referência, validação por `original_amount` + `transaction_id` + `referenceNumber` e liquidação automática via webhook. |
| **Comunicações** | **Ombala SMS + Brevo (Email)** | REST v3 | Envio de códigos OTP/2FA por SMS (Angola) e 11 templates HTML transaccionais (verificação, recibos, alertas, recuperação de conta). |
| **Armazenamento de Mídia** | **Cloudinary + Multer** | 2.11 | Upload, optimização, substituição e gestão segura de avatares, portfólio e documentos KYC (com fallback local). |
| **Validação & Segurança** | **Zod + class-validator + Helmet + bcryptjs** | 4.6 / 0.15 / 8.3 | Validação estrita de `.env` e 100% dos DTOs (anti-Mass Assignment), headers HTTP seguros e hashing forte de palavras-passe. |
| **Observabilidade** | **OpenTelemetry + Terminus + Prometheus** | 0.302 / 12.2 | Tracing correlacionado (`request_id`, `trace_id`, `span_id`), health checks de dependências, dashboard JSON interno e métricas `/metrics`. |
| **Qualidade & CI/CD** | **Vitest + Oxlint + GitHub Actions + k6** | 4.1 / 1.58 | 273 testes automatizados, linter ultrarrápido, auditoria de dependências (`pnpm audit`), SAST, Pen Test automatizado e testes de carga. |

---

## 3. Arquitectura do Backend

### 3.1 Visão Geral dos Fluxos

```mermaid
flowchart LR
    Clients["App Móvel / Web / Admin"] --> Edge["Nginx Edge\n(WAF + DDoS L4/L7 + TLS)"]
    Edge --> Sec["Camada de Segurança NestJS\n(WAF In-App -> ApiAccess -> RateLimit Redis -> CSRF -> Validation)"]
    Sec --> API["API Modular NestJS\n(21 Módulos / 24 Controllers / Socket.IO)"]

    API --> PG[("PostgreSQL 18\n44 Modelos ACID\nPrisma 7")]
    API --> RD[("Redis 7\nCache, Sessões,\nRate Limit & Locks")]
    API --> MQ["BullMQ Filas\n(payments, notifications,\nmatching, reconciliation)"]

    MQ --> Workers["Workers Assíncronos\n(Retry + Backoff)"]
    API --> Gpay["GpayGo Gateway\n(Multicaixa Express / ATM)"]
    Gpay -- "Webhook HMAC/Secret\n(original_amount + txId + ref)" --> API
    Workers --> Ombala["Ombala SMS"]
    Workers --> Brevo["Brevo Email"]
    API --> Cloud["Cloudinary Media"]
```

### 3.2 Organização Modular (21 Módulos de Domínio)
- **Identidade & Acesso:** `auth`, `users`, `admin`, `audit`, `security`.
- **Marketplace & Operação:** `providers`, `service-category`, `bookings`, `chat`, `reviews`, `disputes`, `notifications`.
- **Motor Financeiro:** `payments`, `wallet`, `virtual-card`, `cards`, `withdrawals`, `refunds`, `finance`.
- **Processamento Assíncrono:** `worker` (processamento fora do ciclo HTTP para manter a API sempre rápida).

### 3.3 Arquitectura dos Dois Métodos de Pagamento
A plataforma **não actua como banco custodiante**: apenas regista contabilisticamente os valores reais transaccionados na **GpayGo** e confirmados por webhook autenticado:
1. **Cartão Automático no Registo:** Tanto Clientes como Prestadores recebem automaticamente um cartão/carteira virtual (`Multicaixa`, AOA) ao criar conta.
2. **Método 1 — Carregamento do Cartão + Pagamento com Saldo Digital:**
   - Cliente gera referência GpayGo (`>= 100 AOA`) em `POST /payments/wallet/topup-reference` → paga no Multicaixa Express ou ATM → webhook GpayGo confirma (`original_amount` + `transaction_id` + `referenceNumber`) e **credita automaticamente o cartão do cliente**.
   - Ao pagar um serviço (`POST /payments/wallet/pay` ou `payment_method: "wallet"`), uma **transacção atómica ACID** com protecção anti-double-spending **debita o cartão do cliente** e **credita imediatamente a carteira do prestador**, emitindo fatura automática.
3. **Método 2 — Referência Gerada Directamente pelo Prestador:**
   - Prestador gera uma referência GpayGo (`POST /payments/provider/generate-reference` ou `POST /payments/requests/:id/gpay-reference`) e entrega ao cliente.
   - Cliente paga no Multicaixa Express ou ATM → webhook GpayGo confirma e **credita automaticamente a carteira do prestador**.

---

## 4. Segurança — Defesa em Profundidade (Camadas Implementadas)

Implementámos um modelo de **segurança em múltiplas camadas**, auditado continuamente no CI:

| Pilar de Segurança | Mecanismos Activos em Produção |
|---|---|
| **Segurança a Nível de API** | `Helmet` (CSP, HSTS, X-Frame-Options `DENY`, NoSniff), CORS restrito por allowlist, versionamento `/v1` e `/v2`, sanitização global de inputs (XSS/null-bytes/prototype pollution), `ValidationPipe` estrito (`whitelist` + `forbidNonWhitelisted` contra Mass Assignment em 100% dos DTOs) e ocultação de stack traces em produção. |
| **Autenticação, Brute Force & Anti-Enumeração** | JWT com refresh tokens rotativos e gestão multi-sessão; **bloqueio progressivo de conta** (`15m → 30m → 2h → 24h`); **desafio anti-bot interno (CAPTCHA HMAC-SHA256)** obrigatório após 3 falhas; respostas idênticas + comparação bcrypt dummy em tempo constante (elimina enumeração de emails/telefones); OTP/2FA com expiração curta (5 min), comparação em tempo constante (`timingSafeEqual`) e invalidação à 5.ª falha. |
| **WAF, DDoS & Tráfego Anómalo** | **Nginx Edge WAF** (bloqueio nativo de bots/scanners, SQLi/XSS/Traversal, `/.env`, `/.git`, métodos `TRACE/TRACK` e timeouts anti-Slowloris) + **WAF In-App NestJS** + detecção automática de picos/rajadas (`401/403/404`) com **bloqueio temporário progressivo de IP** (`10m → 30m → 2h`) via Redis. |
| **Rate Limiting Distribuído** | NestJS Throttler com armazenamento distribuído em **Redis**: duplo controlo por **utilizador autenticado** e tecto global por **IP**, perfis diferenciados (App Móvel `1.5x`, Parceiros `3x`, Web `1x`, Público `0.6x`), limites apertados em login/OTP/pagamentos e resposta padronizada `429` com `Retry-After`. |
| **Prevenção de SQL Injection & Payload Abuse** | Uso exclusivo de queries parametrizadas via Prisma ORM, sanitização de pesquisas livres (`pg_trgm`/`LIKE`), limite rígido de payloads (`1mb` JSON/URL-encoded → HTTP `413`), e scanner **SAST automatizado** no CI (`264` ficheiros auditados, `0` padrões inseguros). |
| **CSRF, Bulkhead & Segredos** | Guarda **CSRF Double-Submit HMAC-SHA256** + validação `Origin`/`Referer` para sessões com cookies; **Bulkhead + Timeout** (`503`/`504`) em operações pesadas (exportações, reconciliação, uploads, purgas); **zero hardcodes sensíveis** no código; suporte a **rotação dual-key sem downtime** (JWT, API Key, Webhook) e ficheiros `*_FILE` (Docker/Vault). |
| **Pen Test & Auditoria Contínua** | Suite automatizada de **Penetration Testing** (`pnpm run security:pentest`), auditoria de dependências (`pnpm audit` = **0 CVEs High/Critical**), Dependabot semanal e runbook pré-lançamento (`docs/SECURITY_PENTEST_RUNBOOK.md`). |

---

## 5. Base de Dados e Gestão de Informações

### 5.1 Modelagem e Evolução Controlada
- **44 tabelas relacionais** organizadas por domínio (Utilizadores/Perfis, Prestadores/Verificação KYC, Pedidos/Agendamentos, Chat, Pagamentos/Cartões/Carteiras, Reconciliação/Idempotência, Auditoria/Antifraude/Privacidade).
- **Migrações versionadas e automáticas:** Desenvolvimento usa `prisma migrate dev`; em produção na VPS o container executa automaticamente **`prisma migrate deploy`** no arranque (com validação de conectividade prévia e *auto-baseline* seguro).

### 5.2 Integridade Financeira e Reconciliação Automática
- **Idempotência financeira (`Idempotency-Key`):** Evita cobranças, saques ou reembolsos duplicados em retentativas de rede.
- **Cadeia de Auditoria Imutável (SHA-256):** Cada operação financeira (`FinancialAuditLog`) é encadeada criptograficamente com o hash do registo anterior, permitindo detectar qualquer adulteração via `GET /api/security/financial-audit/verify`.
- **Reconciliação Automática Horária (BullMQ):** Cruza transacções internas com o extracto da GpayGo (usando `original_amount`), valida a soma algébrica e continuidade dos movimentos de todas as carteiras, reprocessa webhooks perdidos/falhados e sinaliza discrepâncias automaticamente com histórico auditado de ajustes.

### 5.3 Privacidade, Criptografia PII e Disaster Recovery
- **Criptografia de Dados Pessoais (AES-256-GCM):** Documentos sensíveis (BI, NIF, IBAN) são cifrados em repouso com chave dedicada (`DATA_ENCRYPTION_KEY`) + índices cegos HMAC para detecção de duplicados sem expor texto claro.
- **Conformidade Legal e Retenção:** Políticas automatizadas de retenção (chat 90d, notificações 180d, sinais antifraude 365d, registos fiscais/financeiros 5 anos), portabilidade (`GET /api/security/privacy/my-data`) e fluxo legal de anonimização/eliminação.
- **Backup & Disaster Recovery:** Scripts prontos e testáveis (`scripts/dr/`) para backup lógico/binário do PostgreSQL e snapshots do Redis, verificação automática de integridade de backups e manual completo de restauro (`docs/DISASTER_RECOVERY.md`).

---

## 6. Desempenho, Observabilidade e Fiabilidade

### 6.1 Otimizações de Performance
- **Cache em Redis** para leituras frequentes e sessões multi-dispositivo sem sobrecarregar o PostgreSQL.
- **Desacoplamento Assíncrono (BullMQ):** Emails, SMS, pós-liquidação de pagamentos, matching e reconciliação correm em *workers* em segundo plano, mantendo os tempos de resposta HTTP baixos.
- **Protecção contra Exaustão de Recursos:** Paginação estrita (`max 100`), limites de payload (`1mb`), Bulkhead de concorrência + timeout em operações pesadas, compressão Gzip e pools otimizados do PostgreSQL (`max_connections=200`, `shared_buffers=256MB`).

### 6.2 Observabilidade 100% Autónoma (Custo Zero Externo)
- **Logs JSON estruturados** com correlação automática via `AsyncLocalStorage` (`request_id`, `trace_id`, `span_id`, `tenant_id`).
- **OpenTelemetry** activo em modo local (pronto para ligar a Jaeger/Tempo quando necessário).
- **Endpoints internos de monitorização:**
  - `GET /api/observability/dashboard` (visão consolidada de latência P50/P95/P99, taxa de erro, filas, RAM/CPU e alertas).
  - `GET /api/observability/profiling` (profiling de pagamentos/matching/saques + detecção de queries lentas do Prisma `> 200ms`).
  - `GET /api/health/dependencies` (saúde real de PostgreSQL, Redis, memória e disco).
  - `GET /api/metrics` (formato Prometheus pronto para ligar Grafana self-hosted quando desejado).
- **Testes de Carga:** Cenários de pico prontos em `test/load/` (`k6` + script Node) para validar comportamento sob stress antes de campanhas de marketing.

### 6.3 Indicadores Actuais de Qualidade (Verificados)
- **Testes Automatizados:** **43 ficheiros / 273 testes** (unitários + integração de fluxos críticos + Pen Test) — **100% PASS**.
- **Análise Estática (SAST):** **264 ficheiros auditados — 0 falhas**.
- **Linter (Oxlint):** **0 erros**.
- **Auditoria de Dependências (`pnpm audit`):** **0 vulnerabilidades High/Critical**.

---

## 7. Capacidade de Crescimento e Plano de Escala

A arquitectura foi desenhada desde o primeiro dia para crescer **sem necessidade de reescrever o backend**:

| Fase de Crescimento | Volume Estimado | Como o Backend Escala (Sem Alterar Código) |
|---|---|---|
| **Fase 1 — Lançamento (Actual)** | Até ~10.000 utilizadores activos | 1 VPS com Coolify/Docker: 1 instância da API + PostgreSQL 18 + Redis 7 + Nginx. Custo operacional mínimo e observabilidade 100% interna. |
| **Fase 2 — Crescimento Regional** | 10.000 a 100.000 utilizadores | **Escala Horizontal Imediata:** Subir 2 a 4 réplicas da API atrás do Nginx/Load Balancer. Como sessões, rate limiting, bloqueios WAF, desafios anti-bot e filas já estão no **Redis**, todas as réplicas partilham o estado sem atrito. Separar os *Workers BullMQ* em containers dedicados. |
| **Fase 3 — Escala Nacional / Multi-Região** | 100.000+ utilizadores | Activar **Read Replicas** do PostgreSQL para relatórios/pesquisas, subir **Prometheus + Grafana** self-hosted (configs já prontas em `docker/observability/`) + OTel Collector, e colocar **Cloudflare** à frente do Nginx para absorção de DDoS volumétrico L3/L4 em rede global. |

---

## 8. Guião de Apresentação por Slides (Reunião de Quinta-feira — ~15 a 20 min)

Sugestão prática de estrutura em **10 slides** para conduzir a reunião de forma clara, visual e confiante:

1. **Slide 1 — Capa & Resumo Executivo (1 min):** *"Autonomous API: Infraestrutura pronta para produção, segura, auditável e desenhada para escalar."* Destacar: 21 módulos, 44 tabelas, 273 testes a passar, 0 CVEs críticos.
2. **Slide 2 — Stack Tecnológico & Papel de Cada Ferramenta (2 min):** Mostrar a tabela resumida da Secção 2 (NestJS 12, PostgreSQL 18, Redis 7/BullMQ, Nginx, Docker/Coolify, GpayGo, Ombala, Brevo, Cloudinary).
3. **Slide 3 — Arquitectura Geral do Sistema (2 min):** Apresentar o diagrama da Secção 3.1, explicando como pedidos leves respondem na hora e tarefas pesadas (SMS, Email, Reconciliação) vão para filas assíncronas.
4. **Slide 4 — Fluxo Financeiro & Pagamentos GpayGo (2,5 min):** Explicar os **2 métodos oficiais** (Cartão virtual carregável + Referência directa do prestador), destacando que não fazemos custódia bancária, validamos sempre `original_amount` + `transaction_id` + `referenceNumber`, e temos reconciliação horária + cadeia SHA-256.
5. **Slide 5 — Segurança em Camadas (Defesa em Profundidade) (2,5 min):** Mostrar as 5 barreiras: Nginx Edge WAF/DDoS → WAF In-App & Anomalias → Rate Limit Redis & CSRF → Auth endurecida (Lockout progressivo, CAPTCHA interno, anti-enumeração, OTP 5 min) → Criptografia AES-256-GCM & SAST/Pen Test no CI.
6. **Slide 6 — Base de Dados, Integridade & Conformidade (2 min):** 44 modelos em PostgreSQL 18 + Prisma 7, migrações automáticas validadas no deploy da VPS, retenção legal de dados, portabilidade e scripts de Backup/Disaster Recovery.
7. **Slide 7 — Desempenho & Observabilidade Autónoma (2 min):** Demonstrar que já monitorizamos latência P95, filas, queries lentas, saúde de dependências e alertas **sem custos de ferramentas externas** (`/api/observability/dashboard`, `/api/metrics`, logs JSON com `trace_id`).
8. **Slide 8 — Qualidade & Maturidade de Engenharia (1,5 min):** Evidenciar os números reais: 273 testes automatizados, pipeline CI com lint + SAST + Pen Test + `pnpm audit` + verificação Docker.
9. **Slide 9 — Capacidade de Crescimento (Roadmap de Escala) (2 min):** Mostrar as 3 fases (Actual → Réplicas Horizontais + Workers dedicados → Read Replicas + Cloudflare + Grafana) sem necessidade de reescrita.
10. **Slide 10 — Próximos Passos Imediatos & Go-Live (1,5 min):**
    - Finalizar chaves finais de produção no Coolify (`GPAY_API_KEY`, `GPAY_WEBHOOK_SECRET_KEY`, `BREVO_API_KEY`).
    - Executar teste de fumo (smoke test) em produção nos 2 métodos de pagamento com valores reais baixos (ex.: 100 AOA).
    - Agendar o primeiro ciclo trimestral de rotação de segredos e Pen Test pré-lançamento.
