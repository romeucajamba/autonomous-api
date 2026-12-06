#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Autonomous API — Recuperação Segura de PostgreSQL (Restore + Verificação)
# Uso: ./scripts/dr/restore-postgres.sh <caminho_do_backup.dump[.enc]> [--yes]
# ==============================================================================

BACKUP_FILE="${1:-}"
AUTO_CONFIRM="${2:-}"

if [[ -z "${BACKUP_FILE}" || ! -f "${BACKUP_FILE}" ]]; then
  echo "Uso: $0 <caminho_do_backup.dump[.enc]> [--yes]" >&2
  exit 1
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[RESTORE_PG][ERROR] Variável DATABASE_URL não definida." >&2
  exit 1
fi

CHECKSUM_FILE="${BACKUP_FILE}.sha256"
if [[ -f "${CHECKSUM_FILE}" ]]; then
  echo "[RESTORE_PG] A validar integridade SHA-256..."
  sha256sum -c "${CHECKSUM_FILE}"
else
  echo "[RESTORE_PG][WARN] Ficheiro .sha256 não encontrado; a prosseguir sem verificação de checksum."
fi

if [[ "${AUTO_CONFIRM}" != "--yes" ]]; then
  read -r -p "ATENÇÃO: Esta operação vai sobrescrever a base em DATABASE_URL. Continuar? (digite RESTORE): " CONFIRM
  if [[ "${CONFIRM}" != "RESTORE" ]]; then
    echo "[RESTORE_PG] Operação cancelada pelo operador."
    exit 1
  fi
fi

WORK_DUMP="${BACKUP_FILE}"
TMP_DECRYPTED=""

cleanup() {
  if [[ -n "${TMP_DECRYPTED}" && -f "${TMP_DECRYPTED}" ]]; then
    rm -f "${TMP_DECRYPTED}"
  fi
}
trap cleanup EXIT

if [[ "${BACKUP_FILE}" == *.enc ]]; then
  if [[ -z "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]]; then
    echo "[RESTORE_PG][ERROR] Backup encriptado requer BACKUP_ENCRYPTION_PASSPHRASE." >&2
    exit 1
  fi
  TMP_DECRYPTED="$(mktemp /tmp/autonomous_restore_XXXXXX.dump)"
  echo "[RESTORE_PG] A desencriptar backup..."
  openssl enc -d -aes-256-cbc -pbkdf2 \
    -in "${BACKUP_FILE}" \
    -out "${TMP_DECRYPTED}" \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE
  WORK_DUMP="${TMP_DECRYPTED}"
fi

echo "[RESTORE_PG] A executar pg_restore --clean --if-exists..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --dbname="${DATABASE_URL}" \
  "${WORK_DUMP}"

echo "[RESTORE_PG] A validar conectividade pós-restore..."
psql "${DATABASE_URL}" -c "SELECT NOW() AS restored_at, COUNT(*) AS users_count FROM users;"

echo "[RESTORE_PG] Recuperação concluída com sucesso."
