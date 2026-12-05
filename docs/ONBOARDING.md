# Guia de Onboarding para Novos Developers

Bem-vindo à equipa de engenharia da **Autonomous API**! Este guia coloca-o a correr, testar e contribuir para o projecto em menos de 15 minutos.

---

## 1. Pré-requisitos

Certifique-se de que tem instalado:
- **Node.js** `>= 22.x` (recomendado `nvm` ou `fnm`)
- **pnpm** `>= 9.x` (`corepack enable && corepack prepare pnpm@latest --activate`)
- **Docker & Docker Compose** (para PostgreSQL e Redis locais)
- **Git**

---

## 2. Configuração Inicial (Day-1 Setup)

```bash
# 1. Clonar o repositório e instalar dependências
git clone <url-do-repositorio>
cd autonomous-api
pnpm install

# 2. Copiar variáveis de ambiente de exemplo
cp .env.example .env
```

### Gerar chaves seguras para o `.env` local
```bash
# Gerar JWT_SECRET e DATA_ENCRYPTION_KEY (32 bytes em hex)
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('DATA_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

Principais variáveis a confirmar no `.env`:
- `DATABASE_URL` — ligação PostgreSQL (ex.: `postgresql://postgres:postgres@localhost:5432/autonomous?schema=public`)
- `REDIS_HOST` / `REDIS_PORT` — ligação Redis (`localhost` / `6379`)
- `JWT_SECRET` — segredo de assinatura JWT (>= 32 chars)
- `API_ACCESS_GUARD_ENABLED=true` e `API_ACCESS_TOKEN` — token/hash Bearer forte exigido em todas as requisições (`Authorization: Bearer <API_ACCESS_TOKEN>` ou `X-API-Access-Token: Bearer <API_ACCESS_TOKEN>`)
- `CORS_ALLOW_ALL=true` e `CORS_ORIGIN="*"` — CORS aberto na fase de integração (alterar `CORS_ALLOW_ALL=false` e listar domínios em `CORS_ORIGIN` antes de abrir ao público)
- `DATA_ENCRYPTION_KEY` — chave AES-256-GCM para BI/NIF, documentos e IBAN
- `SWAGGER_ENABLED=true` e `SWAGGER_PATH=api/docs` — ativa a documentação interativa OpenAPI
- `REQUIRE_IDENTITY_DOC_ON_REGISTER=false` (`true` em produção para exigir BI/NIF obrigatório no registo)

---

## 3. Subir Infraestrutura e Base de Dados

```bash
# Subir PostgreSQL e Redis via Docker Compose
docker compose up -d postgres redis

# Validar schema e gerar Prisma Client (src/generated/prisma)
pnpm exec prisma validate
pnpm exec prisma generate

# Aplicar migrations em desenvolvimento
pnpm exec prisma migrate dev

# (Opcional) Inspecionar tabelas via Prisma Studio
pnpm exec prisma studio
```

> **Atenção**: Nunca execute `prisma migrate reset` nem `prisma db push --force-reset` em ambientes partilhados ou de produção.

---

## 4. Executar a API e Explorar a Documentação

```bash
# Modo desenvolvimento (hot-reload)
pnpm run start:dev
```

Com a API a correr na porta configurada (`PORT=3000` por padrão):
- **Healthcheck**: `http://localhost:3000/api/health` (requer Bearer `API_ACCESS_TOKEN`)
- **Swagger UI (Interativo)**: `http://localhost:3000/api/docs`
- **OpenAPI 3.0 JSON**: `http://localhost:3000/api/docs-json`
- **OpenAPI 3.0 YAML**: `http://localhost:3000/api/docs-yaml`
- **WebSocket Chat**: `ws://localhost:3000/chat` (autenticação via token JWT no handshake)

### Dica para testar no Swagger UI
1. Crie uma conta em `POST /auth/register` e faça login em `POST /auth/login`.
2. Clique em **Authorize** no topo do Swagger UI e cole apenas o `accessToken` (sem o prefixo `Bearer`).
3. O Swagger guarda automaticamente a sessão (`persistAuthorization: true`).

---

## 5. Comandos de Qualidade e Testes

Antes de qualquer commit ou Pull Request, execute:

```bash
# Linter com verificação de tipos (Oxlint)
pnpm run lint

# Compilação TypeScript / NestJS
pnpm run build

# Testes unitários (src/**/*.spec.ts)
pnpm run test

# Testes de integração dos fluxos críticos (pagamento, matching, disputa)
pnpm run test:integration

# Suite completa (unitários + integração)
pnpm run test:all

# Cobertura de código
pnpm run test:cov
```

---

## 6. Como Adicionar uma Nova Funcionalidade (Passo a Passo)

1. **Modelo de Dados (`prisma/schema.prisma`)**:
   - Adicione/altere os modelos e corra `pnpm exec prisma migrate dev --name descricao_clara` seguido de `pnpm exec prisma generate`.
2. **DTOs (`src/modules/<modulo>/dto/`)**:
   - Valide todos os campos com `class-validator` e documente com `@ApiProperty` / `@ApiPropertyOptional`.
3. **Repository (`<modulo>.repository.ts`)**:
   - Centralize todas as queries Prisma e transações `prisma.$transaction`.
4. **Service (`<modulo>.service.ts`)**:
   - Implemente as regras de negócio.
   - Registe acções sensíveis com `AuditService.log(...)` e **qualquer movimento financeiro** com `FinancialAuditService.record(...)`.
   - Encripte dados sensíveis (documentos/IBAN) com `CryptoUtils.encryptSensitive(...)` e remova campos cifrados/hashes antes de devolver respostas.
5. **Controller (`<modulo>.controller.ts`)**:
   - Decore com `@ApiTags(...)` (garantindo que a tag está listada em `SWAGGER_TAGS` em `src/config/swagger.config.ts`), `@ApiBearerAuth('JWT-auth')`, `@ApiOperation`, `@UseGuards(JwtAuthGuard, RolesGuard)`, `@Roles(...)` e `@RequirePermission(...)` quando aplicável.
6. **Testes**:
   - Adicione testes unitários `<modulo>.service.spec.ts` cobrindo casos de sucesso, validações e erros de autorização.
   - Se a funcionalidade alterar fluxos financeiros, matching ou disputas, atualize ou adicione casos em `test/integration/`.

---

## 7. Convenções Críticas e Armadilhas Comuns

- **Imports ESM (`.js`)**: Este repositório usa `"type": "module"`. Todos os imports relativos em `.ts` devem terminar com `.js` (ex.: `import { AuditService } from '../audit/audit.service.js';`).
- **DTOs estritos**: O `ValidationPipe` global tem `forbidNonWhitelisted: true`. Qualquer campo extra não decorado no DTO retorna `400 Bad Request`.
- **Injeção opcional em testes existentes**: Ao adicionar um novo serviço transversal num constructor já existente, avalie `@Optional()` no final dos parâmetros para preservar compatibilidade e desacoplamento.
- **Zero segredos no Git**: Nunca commite `.env`, tokens JWT reais, chaves GPAY ou `DATA_ENCRYPTION_KEY`.

---

## 8. Troubleshooting Rápido

| Sintoma | Causa Provável | Solução |
|---|---|---|
| `Cannot find module '...js'` | Faltou gerar o Prisma Client ou import sem `.js` | Execute `pnpm exec prisma generate` e valide extensões `.js` nos imports relativos |
| `Swagger não abre em /api/docs` | `SWAGGER_ENABLED` está `false` | Defina `SWAGGER_ENABLED=true` no `.env` local |
| `401 Unauthorized` com Refresh Token | Refresh token enviado num endpoint protegido | Utilize o `accessToken` no header `Authorization: Bearer ...` |
| `429 Too Many Requests` em `/requests` | Cooldown antifraude ou rate limit Redis atingido | Limpe a chave `antifraud:cancel_cooldown:<userId>` no Redis local durante testes manuais |
| `Erro de ligação ao PostgreSQL/Redis` | Containers não iniciados | Corra `docker compose up -d postgres redis` e confirme `DATABASE_URL` |

---

## 9. Checklist de Pull Request

- [ ] `pnpm run lint` passa com 0 erros
- [ ] `pnpm run build` compila sem erros
- [ ] `pnpm run test:all` (unitários + integração) passa a 100%
- [ ] Novos endpoints têm `@ApiTags`, `@ApiOperation`, DTOs validados e guardas RBAC adequados
- [ ] Alterações ao `schema.prisma` incluem migration revista e `prisma generate`
- [ ] Operações financeiras registam `FinancialAuditService` e mantêm idempotência

Para detalhes aprofundados do sistema, consulte [docs/ARCHITECTURE.md](./ARCHITECTURE.md) e [docs/ADR.md](./ADR.md).
