"""platform: the audit log is append-only in the database, except rows past its 3 years; indexes
for the retention purges of the audit log and of billing's payment webhooks (handbook 13 §13.5,
§13.11)

The audit log was append-only only by rule (handbook 13 §13.11). A trigger now refuses every
UPDATE, and every DELETE of a row younger than 3 years: the one exception is `purge_audit_log`,
which deletes rows older than that (the privacy notice keeps them 3 years). TRUNCATE is not a row
change and is not caught; nothing in the app truncates the table.

The two indexes let the daily purges (`purge_audit_log` in platform, `purge_payment_webhooks` in
billing) find their old rows in bounded batches without reading the whole table.

Revision ID: 25e8b4ce6779
Revises: c969f90690e0
Create Date: 2026-12-01 09:00:00.000000+00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "25e8b4ce6779"
down_revision: str | Sequence[str] | None = "c969f90690e0"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

APPEND_ONLY = """
CREATE FUNCTION platform.audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- The retention purge (purge_audit_log): only rows older than 3 years may go.
    IF TG_OP = 'DELETE' AND OLD.at < now() - interval '3 years' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'platform.audit_log is append-only: a row goes only after 3 years'
        USING ERRCODE = 'restrict_violation';
END $$
"""


def upgrade() -> None:
    op.create_index("ix_audit_log_at", "audit_log", ["at"], unique=False, schema="platform")
    op.create_index(
        "ix_billing_payment_webhooks_received_at",
        "payment_webhooks",
        ["received_at"],
        unique=False,
        schema="billing",
    )
    op.execute(APPEND_ONLY)
    op.execute(
        "CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON platform.audit_log "
        "FOR EACH ROW EXECUTE FUNCTION platform.audit_log_append_only()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER audit_log_append_only ON platform.audit_log")
    op.execute("DROP FUNCTION platform.audit_log_append_only()")
    op.drop_index(
        "ix_billing_payment_webhooks_received_at", table_name="payment_webhooks", schema="billing"
    )
    op.drop_index("ix_audit_log_at", table_name="audit_log", schema="platform")
