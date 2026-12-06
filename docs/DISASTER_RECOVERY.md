# Estratégia de Backup e Recuperação de Desastre (DR) — Autonomous API

Este documento define os objetivos de continuidade de negócio, a política de backups 3-2-1 e os procedimentos operacionais de recuperação de desastre da plataforma **Autonomous**.

---

## 1. Objetivos de Recuperação (RPO & RTO)

| Componente | RPO (Perda Máxima de Dados) | RTO (Tempo Máximo de Indisponibilidade) | Estratégia |
| :--- | :--- | :--- | :--- |
| **PostgreSQL 18 (Base Principal)** | ≤ 6 horas (snapshots) / ≤ 15 min com WAL archiving | ≤ 30 minutos | `pg_dump --format=custom` agendado + réplica offsite S3/R2 + SHA-256 + AES-256 |
| **Redis 7 (Cache, Sessões & BullMQ)** | ≤ 24 horas (AOF ativo em disco) | ≤ 10 minutos | `appendonly yes` + snapshots RDB diários (`backup-redis.sh`) |
| **Media & Documentos (Cloudinary)** | 0 (redundância multi-zona gerida) | N/A | Armazenamento externo na nuvem + URLs versionadas no PostgreSQL |
| **Aplicação API (Docker / Coolify)** | 0 (GitHub + imagem imutável) | ≤ 10 minutos | Redeploy automático a partir do commit/tag estável |

---

## 2. Política de Backups 3-2-1

1. **3 cópias dos dados**: base ativa em produção + backup local no volume da VPS + cópia offsite encriptada em Object Storage compatível com S3 (Cloudflare R2, AWS S3 ou Backblaze B2).
2. **2 suportes distintos**: disco NVMe da VPS + armazenamento de objetos na nuvem.
3. **1 cópia fora do servidor principal (offsite)**: protege contra falha total da VPS ou ransomware.

### Retenção Recomendada
- **Diários**: mantidos por **14 dias** (`BACKUP_RETENTION_DAYS=14`).
- **Semanais** (domingo): mantidos por **4 semanas** no bucket offsite.
- **Mensais** (dia 1): mantidos por **12 meses** (conformidade financeira e auditoria Lei n.º 22/11 — 5 anos para registos financeiros).

---

## 3. Scripts Automatizados (`scripts/dr/`)

Todos os scripts encontram-se em `scripts/dr/` e possuem atalhos no `package.json`:

```bash
# Backup completo do PostgreSQL (com checksum SHA-256 e encriptação opcional)
DATABASE_URL="postgresql://..." BACKUP_ENCRYPTION_PASSPHRASE="..." pnpm run backup:db

# Verificação automática de integridade (DR Drill sem alterar a BD)
BACKUP_ENCRYPTION_PASSPHRASE="..." pnpm run backup:verify

# Backup do Redis (RDB comprimido + SHA-256)
REDIS_URL="redis://..." pnpm run backup:redis

# Restauro controlado do PostgreSQL
DATABASE_URL="postgresql://..." BACKUP_ENCRYPTION_PASSPHRASE="..." \
  bash scripts/dr/restore-postgres.sh ./backups/postgres/autonomous_pg_YYYYMMDDTHHMMSSZ.dump.enc
```

### Agendamento via Cron / Coolify Scheduled Tasks
```cron
# PostgreSQL a cada 6 horas (00:00, 06:00, 12:00, 18:00 UTC)
0 */6 * * * cd /app && bash scripts/dr/backup-postgres.sh >> /var/log/autonomous-backup-pg.log 2>&1

# Verificação de integridade diária às 03:30 UTC
30 3 * * * cd /app && bash scripts/dr/verify-backup.sh >> /var/log/autonomous-verify-pg.log 2>&1

# Snapshot Redis diário às 02:00 UTC
0 2 * * * cd /app && bash scripts/dr/backup-redis.sh >> /var/log/autonomous-backup-redis.log 2>&1
```

---

## 4. Playbooks de Incidentes

### Cenário A — Corrupção ou Perda Acidental de Dados no PostgreSQL
1. Colocar a API em modo manutenção (ou pausar tráfego no Nginx/Coolify) para evitar escritas concorrentes.
2. Identificar o backup íntegro mais recente (`bash scripts/dr/verify-backup.sh`).
3. Executar `bash scripts/dr/restore-postgres.sh <ficheiro_backup> --yes`.
4. Confirmar migrações: `npx prisma migrate status`.
5. Verificar integridade da cadeia financeira imutável: `GET /security/financial-audit/verify`.
6. Reativar a API e validar `GET /api/health/ready` e `GET /observability/alerts`.

### Cenário B — Perda Total do Redis
1. Subir nova instância Redis 7 com `appendonly yes`.
2. Se necessário, restaurar o último `.rdb.gz` via volume `/data/dump.rdb`.
3. A API tolera degradação transitória do Redis sem crashar (`/api/health/ready` retorna `ready_degraded`).
4. Reenfileirar eventuais jobs falhados via `POST /observability/queues/:queueName/retry-failed` e disparar reconciliação de pagamentos (`POST /finance/reconcile`).

### Cenário C — Falha Total da VPS / Coolify
1. Provisionar nova VPS com Docker + Coolify.
2. Restaurar variáveis de ambiente a partir do cofre seguro de segredos (nunca do Git).
3. Subir PostgreSQL 18 e Redis 7, baixar o último dump encriptado do bucket S3/R2 e executar `restore-postgres.sh`.
4. Fazer deploy da API a partir do repositório GitHub (`main` / última tag).
5. Atualizar DNS e validar `GET /api/health`, login, geração de referência GpayGo, upload Cloudinary e envio Brevo.

---

## 5. Calendário de Simulações (DR Drills)
- **Semanal (automático)**: execução de `scripts/dr/verify-backup.sh` validando SHA-256 e `pg_restore --list`.
- **Mensal**: restauro completo numa base de staging isolada validando contagem de registos, migrações Prisma e integridade da hash-chain financeira.
- **Trimestral**: revisão dos segredos (rotação de chaves `API_ACCESS_TOKEN`, `JWT_SECRET`, `BREVO_API_KEY`, `CLOUDINARY_API_SECRET`) e teste do plano de falha total.
