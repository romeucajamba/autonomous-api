#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Autonomous API — Snapshot Automatizado de Redis (RDB + SHA-256 + Retenção)
# ==============================================================================

BACKUP_DIR="${BACKUP_DIR:-./backups/redis}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-7}"
REDIS_CONTAINER="${REDIS_CONTAINER:-autonomous-redis}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_FILE="${BACKUP_DIR}/autonomous_redis_${TIMESTAMP}.rdb"

mkdir -p "${BACKUP_DIR}"

if [[ -n "${REDIS_URL:-}" ]] && command -v redis-cli >/dev/null 2>&1; then
  echo "[BACKUP_REDIS] A gerar snapshot via redis-cli --rdb..."
  redis-cli -u "${REDIS_URL}" --rdb "${TARGET_FILE}"
elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qx "${REDIS_CONTAINER}"; then
  echo "[BACKUP_REDIS] A disparar BGSAVE no container ${REDIS_CONTAINER}..."
  docker exec "${REDIS_CONTAINER}" redis-cli ${REDIS_PASSWORD:+-a "${REDIS_PASSWORD}"} BGSAVE
  sleep 2
  docker cp "${REDIS_CONTAINER}:/data/dump.rdb" "${TARGET_FILE}"
else
  echo "[BACKUP_REDIS][ERROR] Nem redis-cli com REDIS_URL nem container ${REDIS_CONTAINER} disponíveis." >&2
  exit 1
fi

gzip -f "${TARGET_FILE}"
FINAL_FILE="${TARGET_FILE}.gz"
sha256sum "${FINAL_FILE}" > "${FINAL_FILE}.sha256"

echo "[BACKUP_REDIS] Snapshot concluído: ${FINAL_FILE}"
find "${BACKUP_DIR}" -type f -name "autonomous_redis_*.rdb.gz*" -mtime "+${RETENTION_DAYS}" -delete
