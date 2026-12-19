-- Required for EXCLUDE USING gist on (uuid, tstzrange) and UUID generation
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- App database role: full access to normal tables, INSERT+SELECT only on audit_log
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'dharti_app') THEN
        CREATE ROLE dharti_app LOGIN PASSWORD 'dharti_app_pass';
    END IF;
END
$$;

GRANT CONNECT ON DATABASE dharti TO dharti_app;
GRANT USAGE, CREATE ON SCHEMA public TO dharti_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dharti_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO dharti_app;
