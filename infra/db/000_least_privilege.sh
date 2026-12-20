#!/bin/sh
# =============================================================================
# F2 (audit sécurité phase 4) — moindre privilège pour le rôle applicatif.
#
# Ce script (.sh) est exécuté par docker-entrypoint de l'image postgres
# PENDANT l'initialisation du volume (avant les migrations du server).
# Les variables d'env y sont disponibles (POSTGRES_USER/POSTGRES_DB/DB_USER/
# DB_PASSWORD) — un .sql n'en bénéficierait pas.
#
# PostgreSQL 16+ : le SUPERUSER bootstrap ne peut PAS être dégradé
# (« the bootstrap superuser must have the SUPERUSER attribute »). Le rôle
# applicatif doit donc être distinct du rôle bootstrap :
#   - POSTGRES_USER (défaut postgres) : seul superuser du cluster, réservé
#     à l'administration ;
#   - DB_USER (défaut notebook) : rôle applicatif NOSUPERUSER NOCREATEDB
#     NOCREATEROLE, PROPRIÉTAIRE de sa base — les migrations DDL du server
#     (server/migrations/*.sql) fonctionnent dans cette base, sans droits
#     cluster (CREATE ROLE, lecture d'autres bases, contournement RLS).
# =============================================================================
set -eu
: "${POSTGRES_USER:=postgres}"
DB_USER="${DB_USER:-notebook}"
DB_PASSWORD="${DB_PASSWORD:-change-me-db-password}"
DB_NAME="${POSTGRES_DB:-notebook}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$DB_NAME" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE "${DB_USER}" LOGIN PASSWORD '${DB_PASSWORD}'
      NOSUPERUSER NOCREATEDB NOCREATEROLE;
  ELSE
    ALTER ROLE "${DB_USER}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER DATABASE "${DB_NAME}" OWNER TO "${DB_USER}";
SQL