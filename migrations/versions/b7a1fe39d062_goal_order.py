"""Preserve the order of goals submitted for each match."""

import sqlalchemy as sa
from alembic import op

revision = "b7a1fe39d062"
down_revision = "8d4c16e037fa"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("result_goals", sa.Column("goal_order", sa.Integer(), nullable=True))


def downgrade():
    if op.get_bind().scalar(
        sa.text("SELECT 1 FROM result_goals WHERE goal_order IS NOT NULL LIMIT 1")
    ):
        raise ValueError("Откат удалит сохранённый порядок голов.")
    op.drop_column("result_goals", "goal_order")
