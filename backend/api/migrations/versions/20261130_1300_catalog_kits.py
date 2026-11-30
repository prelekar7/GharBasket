"""catalog: kits made from recipes and their lines (M2 §3.6, US-7)

Revision ID: c969f90690e0
Revises: 9b1e4c7d2a30
Create Date: 2026-11-30 13:00:00.000000+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c969f90690e0"
down_revision: str | Sequence[str] | None = "9b1e4c7d2a30"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "kits",
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("recipe_id", sa.Uuid(), nullable=False),
        sa.Column("servings", sa.Integer(), nullable=False),
        sa.Column("recipe_version", sa.Integer(), nullable=False),
        sa.Column(
            "generated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("generated_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint("servings BETWEEN 1 AND 12", name=op.f("ck_kits_servings")),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["catalog.products.id"],
            name=op.f("fk_kits_product_id_products"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["recipe_id"],
            ["catalog.recipes.id"],
            name=op.f("fk_kits_recipe_id_recipes"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("product_id", name=op.f("pk_kits")),
        sa.UniqueConstraint("recipe_id", "servings", name=op.f("uq_kits_recipe_id_servings")),
        schema="catalog",
    )
    op.create_table(
        "kit_lines",
        sa.Column("kit_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("qty", sa.Numeric(10, 3), nullable=False),
        sa.Column("unit", sa.String(length=8), nullable=False),
        sa.CheckConstraint("qty > 0", name=op.f("ck_kit_lines_qty")),
        sa.CheckConstraint("unit IN ('g', 'ml', 'piece', 'bunch')", name=op.f("ck_kit_lines_unit")),
        sa.ForeignKeyConstraint(
            ["kit_id"],
            ["catalog.kits.product_id"],
            name=op.f("fk_kit_lines_kit_id_kits"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["catalog.products.id"],
            name=op.f("fk_kit_lines_product_id_products"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("kit_id", "product_id", name=op.f("pk_kit_lines")),
        schema="catalog",
    )
    op.create_index(
        op.f("ix_catalog_kit_lines_product_id"),
        "kit_lines",
        ["product_id"],
        unique=False,
        schema="catalog",
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_catalog_kit_lines_product_id"), table_name="kit_lines", schema="catalog")
    op.drop_table("kit_lines", schema="catalog")
    op.drop_table("kits", schema="catalog")
