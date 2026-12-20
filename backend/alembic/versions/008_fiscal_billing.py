"""Add fiscal_documents, fuel_fiscal_mapping and pump_transactions.fiscal_document_id."""
from alembic import op
import sqlalchemy as sa
from pts2_api.db_migration_helpers import add_column_if_missing
from pts2_api.models import FiscalDocument, FuelFiscalMapping

revision = "008"
down_revision = "007"
branch_labels = depends_on = None


def upgrade():
    bind = op.get_bind()
    add_column_if_missing(
        "pump_transactions",
        sa.Column("fiscal_document_id", sa.Integer(), nullable=True),
    )
    indexes = sa.inspect(bind).get_indexes("pump_transactions")
    if not any(i["column_names"] == ["fiscal_document_id"] for i in indexes):
        op.create_index(
            "ix_pump_transactions_fiscal_document_id",
            "pump_transactions",
            ["fiscal_document_id"],
            unique=False,
        )
    for model in (FuelFiscalMapping, FiscalDocument):
        model.__table__.create(bind, checkfirst=True)


def downgrade():
    raise RuntimeError("008 conserva comprobantes fiscales: restaurar un respaldo para revertir el esquema.")
