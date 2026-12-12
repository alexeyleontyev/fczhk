"""Store Telegram photo links and optional custom thumbnails separately from player rows."""

import sqlalchemy as sa
from alembic import op

revision = "8d4c16e037fa"
down_revision = "ce6a4d1f805b"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "player_avatars",
        sa.Column("player_id", sa.Integer(), sa.ForeignKey("players.id"), primary_key=True),
        sa.Column("telegram_url", sa.Text()),
        sa.Column("image_hash", sa.String(64)),
        sa.Column("content", sa.LargeBinary()),
    )


def downgrade():
    if op.get_bind().scalar(
        sa.text("SELECT 1 FROM player_avatars WHERE content IS NOT NULL LIMIT 1")
    ):
        raise ValueError("Сохранены фотографии игроков. Откат приведёт к потере данных.")
    op.drop_table("player_avatars")
