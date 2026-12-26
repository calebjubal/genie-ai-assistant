"""the parts of a home address, so a form can show them again

The column may be empty: older accounts and eval users only have the one line, and
the running version of the API keeps working while this is applied.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('users', sa.Column('address_parts', JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column('users', 'address_parts')
