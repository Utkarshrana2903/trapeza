DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'trapeza_app') THEN
        CREATE ROLE trapeza_app
            LOGIN
            PASSWORD 'trapeza_app_password'
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOBYPASSRLS;
    END IF;
END
$$;

GRANT CONNECT ON DATABASE trapeza TO trapeza_app;
GRANT USAGE ON SCHEMA public TO trapeza_app;

ALTER DEFAULT PRIVILEGES FOR ROLE trapeza_admin IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO trapeza_app;
ALTER DEFAULT PRIVILEGES FOR ROLE trapeza_admin IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO trapeza_app;