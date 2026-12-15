#!/usr/bin/env bash
# ===========================================================================
# backup.sh — sauvegarde de la stack Notebook (Phase 2 INFRA).
#
# Contenu :
#   - dump logique PostgreSQL (pg_dump, via le conteneur db épinglé) ;
#   - archives tar des volumes uploads et render-results (via un conteneur
#     one-shot basé sur l'image postgres épinglée : tar y est présent).
#
# Usage :
#   infra/backup.sh                 # sauvegarde horodatée + rotation
#   BACKUP_DIR=/chemin BACKUP_KEEP=30 infra/backup.sh
#
# Prérequis : stack démarrée (docker compose up -d) et DOCKER_HOST correct
# en runtime podman (voir infra/README.md).
# ===========================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="docker compose --project-directory ${REPO_ROOT}"

BACKUP_DIR="${BACKUP_DIR:-${REPO_ROOT}/backups}"
BACKUP_KEEP="${BACKUP_KEEP:-7}"

# Image épinglée pour pg_dump et tar (celle du service db du compose).
PINNED_IMAGE="docker.io/library/postgres:18-alpine@sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58"

STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="${BACKUP_DIR}/${STAMP}"
mkdir -p "${DEST}"

echo "[backup] destination : ${DEST}"

# --- 1. Dump PostgreSQL (pg_dump dans le conteneur db) ----------------------
echo "[backup] pg_dump ..."
${COMPOSE} exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > "${DEST}/db.dump"

# --- 2. Volumes (tar via conteneur one-shot, montage nom du volume) ---------
archive_volume() {
  local vol="$1" name="$2"
  echo "[backup] volume ${vol} -> ${name}.tar.gz"
  docker run --rm \
    -v "${vol}:/vol:ro" \
    -v "${DEST}:/dest" \
    "${PINNED_IMAGE}" \
    tar -czf "/dest/${name}.tar.gz" -C /vol .
}
archive_volume "notebook_uploads" "uploads"
archive_volume "notebook_render-results" "render-results"

# --- 3. Manifeste ------------------------------------------------------------
{
  echo "created=${STAMP}"
  echo "host=$(hostname)"
  ${COMPOSE} ps 2>/dev/null || true
} > "${DEST}/manifest.txt"

# --- 4. Rotation : ne garder que les BACKUP_KEEP plus récentes --------------
echo "[backup] rotation (keep=${BACKUP_KEEP})"
ls -1dt "${BACKUP_DIR}"/*/ 2>/dev/null | tail -n +$((BACKUP_KEEP + 1)) | while read -r old; do
  echo "[backup] suppression : ${old}"
  rm -rf "${old}"
done

echo "[backup] terminé : ${DEST}"
du -sh "${DEST}" 2>/dev/null || true