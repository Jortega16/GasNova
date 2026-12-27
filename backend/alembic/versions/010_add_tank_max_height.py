"""Add local maximum tank height."""

from alembic import op
import sqlalchemy as sa

revision = "010_add_tank_max_height"
down_revision = "009_billing_integrations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tank_configuration", sa.Column("max_height_mm", sa.Float(), nullable=True, server_default="3500"))


def downgrade() -> None:
    op.drop_column("tank_configuration", "max_height_mm")
