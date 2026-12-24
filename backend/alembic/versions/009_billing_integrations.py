"""Add tenant/environment scoped billing integrations."""
from alembic import op
from pts2_api.models import BillingIntegration
revision = "009"
down_revision = "008"
branch_labels = depends_on = None
def upgrade():
    BillingIntegration.__table__.create(op.get_bind(), checkfirst=True)
def downgrade():
    op.drop_table("billing_integrations")
