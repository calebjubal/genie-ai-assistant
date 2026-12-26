"""where an order is delivered to, for the map

Both columns may be empty, so orders from before the map stay valid and the
running version of the API keeps working while this is applied.
"""

import sqlalchemy as sa
from alembic import op

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('orders', sa.Column('lat', sa.Float(), nullable=True))
    op.add_column('orders', sa.Column('lng', sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column('orders', 'lng')
    op.drop_column('orders', 'lat')
