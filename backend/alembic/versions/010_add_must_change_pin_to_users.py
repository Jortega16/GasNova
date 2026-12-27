"""Add must_change_pin column to users table."""

from __future__ import annotations

import sqlalchemy as sa

from pts2_api.db_migration_helpers import add_column_if_missing, drop_column_if_exists

revision = "010"
down_revision = "009"
branch_labels = depends_on = None


def upgrade() -> None:
    add_column_if_missing(
        "users",
        sa.Column(
            "must_change_pin",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    drop_column_if_exists("users", "must_change_pin")
