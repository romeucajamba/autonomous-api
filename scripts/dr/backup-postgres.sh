#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Autonomous API — Backup Automatizado de PostgreSQL (Formato Custom + SHA-256)
# Suporta encriptação opcional AES-256-CBC, upload offsite S3/R2 e retenção.
# ==============================================================================

BACKUP_DIR="${BACKUP_DIR:-./backups/postgres}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PREFIX="autonomous_pg_${TIMESTAMP}"

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[BACKUP_PG][ERROR] Variável DATABASE_URL não definida." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"

RAW_DUMP="${BACKUP_DIR}/${PREFIX}.dump"
FINAL_ARTIFACT="${RAW_DUMP}"

echo "[BACKUP_PG] A iniciar pg_dump em ${RAW_DUMP}..."
pg_dump \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  --file="${RAW_DUMP}" \
  "${DATABASE_URL}"

if [[ -n "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]]; then
  ENC_DUMP="${RAW_DUMP}.enc"
  echo "[BACKUP_PG] A encriptar backup com AES-256-CBC..."
  openssl enc -aes-256-cbc -pbkdf2 -salt \
    -in "${RAW_DUMP}" \
    -out "${ENC_DUMP}" \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE
  rm -f "${RAW_DUMP}"
  FINAL_ARTIFACT="${ENC_DUMP}"
fi

CHECKSUM_FILE="${FINAL_ARTIFACT}.sha256"
sha256sum "${FINAL_ARTIFACT}" > "${CHECKSUM_FILE}"

SIZE_HUMAN="$(du -h "${FINAL_ARTIFACT}" | awk '{print $1}')"
echo "[BACKUP_PG] Backup concluído: ${FINAL_ARTIFACT} (${SIZE_HUMAN})"
echo "[BACKUP_PG] Checksum gravado em: ${CHECKSUM_FILE}"

if [[ -n "${BACKUP_S3_BUCKET:-}" ]]; then
  if command -v aws >/dev/null 2>&1; then
    S3_TARGET="s3://${BACKUP_S3_BUCKET%/}/postgres/$(basename "${FINAL_ARTIFACT}")"
    echo "[BACKUP_PG] A replicar backup offsite para ${S3_TARGET}..."
    aws s3 cp "${FINAL_ARTIFACT}" "${S3_TARGET}" ${BACKUP_S3_ENDPOINT:+--endpoint-url "${BACKUP_S3_ENDPOINT}"}
    aws s3 cp "${CHECKSUM_FILE}" "${S3_TARGET}.sha256" ${BACKUP_S3_ENDPOINT:+--endpoint-url "${BACKUP_S3_ENDPOINT}"}
  else
    echo "[BACKUP_PG][WARN] BACKUP_S3_BUCKET definido mas 'aws' CLI não está instalado." >&2
  fi
fi

echo "[BACKUP_PG] A limpar backups locais com mais de ${RETENTION_DAYS} dias..."
find "${BACKUP_DIR}" -type f \( -name "autonomous_pg_*.dump*" \) -mtime "+${RETENTION_DAYS}" -delete

echo "[BACKUP_PG] Operação finalizada com sucesso."
