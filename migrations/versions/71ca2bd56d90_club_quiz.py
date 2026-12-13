"""Club quizzes, independent of football permissions and standings."""

import sqlalchemy as sa
from alembic import op

revision = "71ca2bd56d90"
down_revision = "b7a1fe39d062"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "quiz_access",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("mode", sa.String(12), nullable=False),
        sa.Column("hosts", sa.JSON, nullable=False),
        sa.Column("testers", sa.JSON, nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
    )
    op.create_table(
        "quiz_templates",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("definition", sa.JSON, nullable=False),
    )
    op.create_table(
        "quiz_games",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("template_id", sa.Integer, sa.ForeignKey("quiz_templates.id"), nullable=False),
        sa.Column("slot", sa.Integer, unique=True),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("testing", sa.Boolean, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("snapshot", sa.JSON, nullable=False),
        sa.Column("state", sa.JSON, nullable=False),
    )
    op.create_table(
        "quiz_teams",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("game_id", sa.Integer, sa.ForeignKey("quiz_games.id"), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("captain", sa.Integer, sa.ForeignKey("players.id"), nullable=False),
        sa.Column("members", sa.JSON, nullable=False),
        sa.Column("sheets", sa.JSON, nullable=False),
        sa.UniqueConstraint("game_id", "name"),
    )
    op.create_table(
        "quiz_media",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("mime", sa.String(40), nullable=False),
        sa.Column("content", sa.LargeBinary, nullable=False),
    )


def downgrade():
    for table in ("quiz_games", "quiz_templates", "quiz_media", "quiz_access"):
        if op.get_bind().scalar(sa.text(f"SELECT 1 FROM {table} LIMIT 1")):
            raise ValueError("Откат приведёт к потере данных квиза.")
    for table in ("quiz_teams", "quiz_games", "quiz_templates", "quiz_media", "quiz_access"):
        op.drop_table(table)
