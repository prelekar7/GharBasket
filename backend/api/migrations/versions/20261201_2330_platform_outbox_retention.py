"""platform: an index for the sent-outbox retention purge (handbook 13 §13.5)

`purge_sent_outbox` deletes outbox events 30 days after they were sent, in batches. This partial
index (sent rows only; the relay's `ix_outbox_unsent` covers the unsent ones) lets each batch find
its rows without reading the whole table.

Revision ID: 8f3a6c1d92b4
Revises: 25e8b4ce6779
Create Date: 2026-12-01 18:00:00.000000+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "8f3a6c1d92b4"
down_revision: str | Sequence[str] | None = "25e8b4ce6779"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_outbox_sent",
        "outbox",
        ["sent_at"],
        unique=False,
        schema="platform",
        postgresql_where=sa.text("sent_at IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_outbox_sent",
        table_name="outbox",
        schema="platform",
        postgresql_where=sa.text("sent_at IS NOT NULL"),
    )
