"""rls_immutability_and_zero_sum_trigger

Revision ID: 0002_rls_ledger_guards
Revises: c9931abcd114
Create Date: 2026-12-24 21:30:00
"""
from collections.abc import Sequence

from alembic import op

revision: str = "0002_rls_ledger_guards"
down_revision: str | Sequence[str] | None = "c9931abcd114"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STRICT_MERCHANT_RLS_TABLES = (
    "api_keys",
    "audit_logs",
    "ledger_accounts",
    "journal_entries",
    "ledger_lines",
    "payment_intents",
    "refunds",
    "idempotency_records",
    "webhook_endpoints",
    "webhook_events",
    "webhook_deliveries",
)


def upgrade() -> None:
    # 1. Explicit baseline grants to non-superuser runtime role
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO trapeza_app;")
    op.execute("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO trapeza_app;")

    # 2. Append-only immutability on financial ledger & audit trail
    op.execute("REVOKE UPDATE, DELETE ON audit_logs, journal_entries, ledger_lines FROM trapeza_app;")

    # 3. Row-Level Security on merchant_memberships (visible by active merchant OR own user_id)
    op.execute("ALTER TABLE merchant_memberships ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE merchant_memberships FORCE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY membership_isolation_policy ON merchant_memberships
            FOR ALL
            TO trapeza_app
            USING (
                merchant_id = NULLIF(current_setting('app.current_merchant_id', true), '')::uuid
                OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
            WITH CHECK (
                merchant_id = NULLIF(current_setting('app.current_merchant_id', true), '')::uuid
            );
        """
    )

    # 4. Strict Row-Level Security on all 11 merchant-scoped operational & financial tables
    for table in STRICT_MERCHANT_RLS_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
        op.execute(
            f"""
            CREATE POLICY {table}_merchant_isolation ON {table}
                FOR ALL
                TO trapeza_app
                USING (
                    merchant_id = NULLIF(current_setting('app.current_merchant_id', true), '')::uuid
                )
                WITH CHECK (
                    merchant_id = NULLIF(current_setting('app.current_merchant_id', true), '')::uuid
                );
            """
        )

    # 5. Narrow SECURITY DEFINER resolver for API key authentication (exact hash lookup only)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION resolve_api_key(p_key_hash TEXT)
        RETURNS TABLE (
            id UUID,
            merchant_id UUID,
            key_type api_key_type,
            mode merchant_mode,
            scopes JSONB,
            revoked_at TIMESTAMPTZ
        )
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = public
        AS $$
        BEGIN
            RETURN QUERY
            SELECT ak.id, ak.merchant_id, ak.key_type, ak.mode, ak.scopes, ak.revoked_at
            FROM api_keys ak
            WHERE ak.key_hash = p_key_hash
            LIMIT 1;
        END;
        $$;
        """
    )
    op.execute("REVOKE ALL ON FUNCTION resolve_api_key(TEXT) FROM PUBLIC;")
    op.execute("GRANT EXECUTE ON FUNCTION resolve_api_key(TEXT) TO trapeza_app;")

    # 6. Deferred Zero-Sum Double-Entry Trigger (enforced at transaction COMMIT)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION enforce_journal_entry_zero_sum()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        AS $$
        DECLARE
            v_debit_total BIGINT;
            v_credit_total BIGINT;
            v_line_count INTEGER;
        BEGIN
            SELECT
                COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END), 0),
                COUNT(*)
            INTO v_debit_total, v_credit_total, v_line_count
            FROM ledger_lines
            WHERE journal_entry_id = NEW.journal_entry_id;

            IF v_line_count < 2 THEN
                RAISE EXCEPTION
                    'Journal entry % must have at least 2 ledger lines (found %)',
                    NEW.journal_entry_id, v_line_count;
            END IF;

            IF v_debit_total <> v_credit_total THEN
                RAISE EXCEPTION
                    'Unbalanced journal entry %: total debits (%) != total credits (%)',
                    NEW.journal_entry_id, v_debit_total, v_credit_total;
            END IF;

            RETURN NULL;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_enforce_journal_zero_sum
            AFTER INSERT ON ledger_lines
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW
            EXECUTE FUNCTION enforce_journal_entry_zero_sum();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_enforce_journal_zero_sum ON ledger_lines;")
    op.execute("DROP FUNCTION IF EXISTS enforce_journal_entry_zero_sum();")
    op.execute("DROP FUNCTION IF EXISTS resolve_api_key(TEXT);")

    for table in STRICT_MERCHANT_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_merchant_isolation ON {table};")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY;")

    op.execute("DROP POLICY IF EXISTS membership_isolation_policy ON merchant_memberships;")
    op.execute("ALTER TABLE merchant_memberships NO FORCE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE merchant_memberships DISABLE ROW LEVEL SECURITY;")
    op.execute("GRANT UPDATE, DELETE ON audit_logs, journal_entries, ledger_lines TO trapeza_app;")