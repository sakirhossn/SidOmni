-- SidOmni PostgreSQL Least-Privilege Role Bootstrap
-- Runs as superuser ONLY during initial database provisioning.
-- Replace placeholder passwords before running in any shared or staging environment.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_migrator') THEN
    CREATE ROLE sidomni_migrator WITH LOGIN PASSWORD 'CHANGE_ME_MIGRATOR_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
  ELSE
    ALTER ROLE sidomni_migrator WITH BYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_app') THEN
    CREATE ROLE sidomni_app WITH LOGIN PASSWORD 'CHANGE_ME_APP_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sidomni_maintenance') THEN
    CREATE ROLE sidomni_maintenance WITH LOGIN PASSWORD 'CHANGE_ME_MAINT_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- Pre-install pgcrypto as superuser so non-superuser migrator can run IF NOT EXISTS safely
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Grant schema ownership to sidomni_migrator (NOT to sidomni_app)
ALTER SCHEMA public OWNER TO sidomni_migrator;
GRANT ALL ON SCHEMA public TO sidomni_migrator;
GRANT USAGE ON SCHEMA public TO sidomni_app;
GRANT USAGE ON SCHEMA public TO sidomni_maintenance;

-- Pre-create pgboss schema for worker queue (least-privilege: sidomni_app owns only pgboss, not public)
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION sidomni_app;

-- Default privileges for tables/sequences created by sidomni_migrator
ALTER DEFAULT PRIVILEGES FOR ROLE sidomni_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sidomni_app;

ALTER DEFAULT PRIVILEGES FOR ROLE sidomni_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO sidomni_app;

ALTER DEFAULT PRIVILEGES FOR ROLE sidomni_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO sidomni_maintenance;
