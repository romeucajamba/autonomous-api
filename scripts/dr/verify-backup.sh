#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Autonomous API — Verificador de Integridade de Backups (DR Drill Automático)
# Valida checksum SHA-256 e estrutura interna pg_restore --list sem alterar a BD.
# ==============================================================================

BACKUP_DIR="${BACKUP_DIR:-./backups/postgres}"
TARGET="${1:-}"

if [[ -z "${TARGET}" ]]; then
  TARGET="$(ls -t "${BACKUP_DIR}"/autonomous_pg_*.dump* 2>/dev/null | grep -v '\.sha256$' | head -n 1 || true)"
fi

if [[ -z "${TARGET}" || ! -f "${TARGET}" ]]; then
  echo "[VERIFY_BACKUP][ERROR] Nenhum ficheiro de backup encontrado em ${BACKUP_DIR}." >&2
  exit 1
fi

echo "[VERIFY_BACKUP] A inspecionar: ${TARGET}"

if [[ -f "${TARGET}.sha256" ]]; then
  sha256sum -c "${TARGET}.sha256"
else
  echo "[VERIFY_BACKUP][WARN] Ficheiro .sha256 ausente."
fi

WORK_DUMP="${TARGET}"
TMP_DEC=""
trap '[[ -n "${TMP_DEC}" && -f "${TMP_DEC}" ]] && rm -f "${TMP_DEC}"' EXIT

if [[ "${TARGET}" == *.enc ]]; then
  if [[ -z "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]]; then
    echo "[VERIFY_BACKUP][ERROR] Defina BACKUP_ENCRYPTION_PASSPHRASE para validar backup encriptado." >&2
    exit 1
  fi
  TMP_DEC="$(mktemp /tmp/autonomous_verify_XXXXXX.dump)"
  openssl enc -d -aes-256-cbc -pbkdf2 \
    -in "${TARGET}" \
    -out "${TMP_DEC}" \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE
  WORK_DUMP="${TMP_DEC}"
fi

OBJECTS_COUNT="$(pg_restore --list "${WORK_DUMP}" | wc -l)"
if [[ "${OBJECTS_COUNT}" -lt 5 ]]; then
  echo "[VERIFY_BACKUP][ERROR] Backup parece vazio ou corrompido (${OBJECTS_COUNT} entradas)." >&2
  exit 1
fi

echo "[VERIFY_BACKUP] Backup VÁLIDO (${OBJECTS_COUNT} objetos de catálogo verificados)."
