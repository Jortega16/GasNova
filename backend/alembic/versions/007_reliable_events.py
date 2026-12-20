"""Add reliable events, sale identities, native units and reconciliation evidence."""
from alembic import op
import sqlalchemy as sa
from pts2_api.db_migration_helpers import add_column_if_missing
from pts2_api.models import ControllerEvent, DeviceUnit, Reconciliation, ReconciliationAudit, PumpAuthorization
revision = '007'
down_revision = '006'
branch_labels = depends_on = None


def upgrade():
    for table in ('pump_transactions', 'pending_transactions'):
        for name, kind in [('sale_key', sa.String(64)), ('controller_id', sa.String(100)),
                           ('native_unit', sa.String(10)), ('native_volume', sa.Float()),
                           ('native_price', sa.Float()), ('volume_liters', sa.Float()),
                           ('price_per_liter', sa.Float())]:
            add_column_if_missing(table, sa.Column(name, kind, nullable=True))
        indexes = sa.inspect(op.get_bind()).get_indexes(table)
        constraints = sa.inspect(op.get_bind()).get_unique_constraints(table)
        if not any(i.get('unique', True) and i['column_names'] == ['sale_key'] for i in indexes + constraints):
            op.create_index('uq_' + table + '_sale_key', table, ['sale_key'], unique=True)
    add_column_if_missing('scheduled_prices', sa.Column('results', sa.JSON(), nullable=True))
    for model in (ControllerEvent, DeviceUnit, Reconciliation, ReconciliationAudit, PumpAuthorization):
        model.__table__.create(op.get_bind(), checkfirst=True)


def downgrade():
    raise RuntimeError('007 conserva evidencia y unidades: restaurar un respaldo para revertir el esquema.')
