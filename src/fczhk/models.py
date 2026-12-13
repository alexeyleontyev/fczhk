from datetime import datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base, UTCDateTime, now
from .guest_keepers import GUEST_KEEPER_ALIAS, SHARED_KEEPER_ALIASES


class Player(Base):
    __tablename__ = "players"
    __table_args__ = (Index("uq_players_alias", "alias", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    telegram_id: Mapped[int | None] = mapped_column(BigInteger, unique=True)
    telegram_username: Mapped[str | None] = mapped_column(String(32))
    alias: Mapped[str] = mapped_column(String(60))
    # NULL preserves legacy ADMIN_IDS until the owner explicitly changes access.
    admin_access: Mapped[bool | None] = mapped_column(Boolean)
    admin_access_revision: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    merged_into: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)

    @property
    def shared_keeper(self) -> bool:
        return self.telegram_id is None and self.alias in SHARED_KEEPER_ALIASES

    @property
    def display_alias(self) -> str:
        return GUEST_KEEPER_ALIAS if self.shared_keeper else self.alias


class PlayerAvatar(Base):
    __tablename__ = "player_avatars"
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), primary_key=True)
    telegram_url: Mapped[str | None] = mapped_column(Text)
    image_hash: Mapped[str | None] = mapped_column(String(64))
    content: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)


class LoginSession(Base):
    __tablename__ = "login_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    checked_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class BotCallbackReceipt(Base):
    __tablename__ = "bot_callback_receipts"
    id: Mapped[str] = mapped_column(String(150), primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class Match(Base):
    __tablename__ = "matches"
    __table_args__ = (CheckConstraint("field_limit >= 2 AND keeper_limit >= 0"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    game_day: Mapped[str] = mapped_column(String(10), unique=True)
    season: Mapped[str] = mapped_column(
        String(40), default="2026", server_default="2026", index=True
    )
    starts_at: Mapped[datetime] = mapped_column(UTCDateTime)
    scheduled_opening_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    collection_image_id: Mapped[str | None] = mapped_column(ForeignKey("post_images.id"))
    location: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    cost: Mapped[int] = mapped_column(Integer, default=0)
    payment_details: Mapped[str] = mapped_column(Text, default="")
    field_limit: Mapped[int] = mapped_column(default=16)
    keeper_limit: Mapped[int] = mapped_column(default=2)
    status: Mapped[str] = mapped_column(String(20), default="draft")
    version: Mapped[int] = mapped_column(default=1)
    roster_version: Mapped[int] = mapped_column(default=0)
    approved_version: Mapped[int | None] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class Registration(Base):
    __tablename__ = "registrations"
    __table_args__ = (
        UniqueConstraint("match_id", "player_id"),
        CheckConstraint("position IN ('field', 'keeper')"),
        CheckConstraint("team IS NULL OR team IN ('white', 'black')"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    position: Mapped[str] = mapped_column(String(10))
    registered_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    paid: Mapped[bool] = mapped_column(Boolean, default=False)
    payment_reported: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )
    payment_reported_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    selected: Mapped[bool] = mapped_column(Boolean, default=False)
    forced: Mapped[bool] = mapped_column(Boolean, default=False)
    team: Mapped[str | None] = mapped_column(String(10))


class GameTemplate(Base):
    __tablename__ = "game_template"
    __table_args__ = (
        CheckConstraint("opening_weekday BETWEEN 0 AND 6", name="ck_template_opening_weekday"),
        CheckConstraint("game_weekday BETWEEN 0 AND 6", name="ck_template_game_weekday"),
        CheckConstraint(
            "opening_weekday != game_weekday OR opening_time < start_time",
            name="ck_template_opening_before_game",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    version: Mapped[int] = mapped_column(default=1)
    opening_weekday: Mapped[int] = mapped_column(default=1, server_default=text("1"))
    opening_time: Mapped[str] = mapped_column(String(5), default="12:00", server_default="12:00")
    game_weekday: Mapped[int] = mapped_column(default=4, server_default=text("4"))
    start_time: Mapped[str] = mapped_column(String(5), default="20:00")
    location: Mapped[str] = mapped_column(String(200), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    cost: Mapped[int] = mapped_column(default=0)
    payment_details: Mapped[str] = mapped_column(Text, default="")
    announcements_chat_id: Mapped[str] = mapped_column(String(100), default="", server_default="")
    extended_chat_id: Mapped[str] = mapped_column(String(100), default="", server_default="")
    extended_auction_enabled: Mapped[bool] = mapped_column(
        default=True, server_default=text("true")
    )
    extended_registration_enabled: Mapped[bool] = mapped_column(
        default=True, server_default=text("true")
    )
    extended_cancellation_enabled: Mapped[bool] = mapped_column(
        default=True, server_default=text("true")
    )
    announcement_enabled: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    announcement_minutes: Mapped[int] = mapped_column(default=30, server_default=text("30"))
    payment_reminder_enabled: Mapped[bool] = mapped_column(
        default=False, server_default=text("false")
    )
    payment_reminder_weekday: Mapped[int] = mapped_column(default=3, server_default=text("3"))
    payment_reminder_time: Mapped[str] = mapped_column(
        String(5), default="18:00", server_default="18:00"
    )


class Audit(Base):
    __tablename__ = "audit"
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"), index=True)
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    action: Mapped[str] = mapped_column(String(80))
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class TeamSnapshot(Base):
    __tablename__ = "team_snapshots"
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    version: Mapped[int] = mapped_column()
    teams: Mapped[list] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    __table_args__ = (UniqueConstraint("match_id", "version"),)


class LineupProposal(Base):
    __tablename__ = "lineup_proposals"
    __table_args__ = (
        UniqueConstraint("match_id", "author_id", name="uq_lineup_proposal_author"),
        CheckConstraint("revision >= 1", name="ck_lineup_proposal_revision"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    author_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    revision: Mapped[int] = mapped_column(default=1)
    roster_version: Mapped[int] = mapped_column()
    fingerprint: Mapped[str] = mapped_column(String(64))
    data: Mapped[dict] = mapped_column(JSON)
    published: Mapped[bool] = mapped_column(default=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class PostImage(Base):
    __tablename__ = "post_images"
    __table_args__ = (CheckConstraint("size > 0 AND size <= 10000000"),)
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    content: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
    mime_type: Mapped[str] = mapped_column(String(30))
    size: Mapped[int] = mapped_column()
    width: Mapped[int] = mapped_column()
    height: Mapped[int] = mapped_column()
    created_by: Mapped[int] = mapped_column(ForeignKey("players.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class Publication(Base):
    __tablename__ = "publications"
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"), index=True)
    dedupe_key: Mapped[str | None] = mapped_column(String(160), unique=True)
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    kind: Mapped[str] = mapped_column(String(15))
    version: Mapped[int] = mapped_column()
    text: Mapped[str] = mapped_column(Text)
    image_id: Mapped[str | None] = mapped_column(ForeignKey("post_images.id"))
    status: Mapped[str] = mapped_column(String(20), default="pending")
    attempts: Mapped[int] = mapped_column(default=0)
    message_ids: Mapped[list] = mapped_column(JSON, default=list)
    chat_id: Mapped[str] = mapped_column(String(100), default="")
    error: Mapped[str | None] = mapped_column(Text)
    stale: Mapped[bool] = mapped_column(Boolean, default=False)
    stale_heading: Mapped[str | None] = mapped_column(String(100))
    stale_marked: Mapped[bool] = mapped_column(Boolean, default=False)
    claimed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    next_attempt_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    __table_args__ = (UniqueConstraint("match_id", "kind", "version"),)


class RatingState(Base):
    """Singleton serializes rating writes and immutable team-input captures."""

    __tablename__ = "rating_state"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    revision: Mapped[int] = mapped_column(default=0)


class Rating(Base):
    __tablename__ = "ratings"
    __table_args__ = (
        UniqueConstraint("author_id", "player_id", "position"),
        CheckConstraint("author_id <> player_id"),
        CheckConstraint("defense BETWEEN 0 AND 50"),
        CheckConstraint(
            "(position = 'field' AND attack IS NOT NULL AND attack BETWEEN 0 AND 50) OR (position = 'keeper' AND attack IS NULL)"
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    author_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    position: Mapped[str] = mapped_column(String(10))
    attack: Mapped[int | None] = mapped_column()
    defense: Mapped[int] = mapped_column()
    revision: Mapped[int] = mapped_column(default=1)
    withdrawn: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class RatingHistory(Base):
    __tablename__ = "rating_history"
    __table_args__ = (UniqueConstraint("rating_id", "revision"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    rating_id: Mapped[int] = mapped_column(ForeignKey("ratings.id"), index=True)
    revision: Mapped[int] = mapped_column()
    withdrawn: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    attack: Mapped[int | None] = mapped_column()
    defense: Mapped[int] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class ImportedRating(Base):
    """Exact source vote; current app votes from the same author supersede it."""

    __tablename__ = "imported_ratings"
    __table_args__ = (
        UniqueConstraint("source_id", "author_id", "player_id", "position"),
        CheckConstraint("author_id <> player_id"),
        CheckConstraint("position = 'field'"),
        CheckConstraint("attack_milli BETWEEN 0 AND 5000"),
        CheckConstraint("defense_milli BETWEEN 0 AND 5000"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    source_id: Mapped[str] = mapped_column(String(100))
    source_sha256: Mapped[str] = mapped_column(String(64))
    author_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    position: Mapped[str] = mapped_column(String(10), default="field")
    attack_milli: Mapped[int] = mapped_column()
    defense_milli: Mapped[int] = mapped_column()
    attack_cell: Mapped[str] = mapped_column(String(12))
    defense_cell: Mapped[str] = mapped_column(String(12))
    imported_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class MatchRating(Base):
    """A fallback bound to a registration, never a permanent player rating."""

    __tablename__ = "match_ratings"
    __table_args__ = (
        CheckConstraint("defense BETWEEN 0 AND 50"),
        CheckConstraint(
            "(position = 'field' AND attack IS NOT NULL AND attack BETWEEN 0 AND 50) OR (position = 'keeper' AND attack IS NULL)"
        ),
    )
    registration_id: Mapped[int] = mapped_column(ForeignKey("registrations.id"), primary_key=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    position: Mapped[str] = mapped_column(String(10))
    attack: Mapped[int | None] = mapped_column()
    defense: Mapped[int] = mapped_column()
    revision: Mapped[int] = mapped_column(default=1)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class BalanceRun(Base):
    __tablename__ = "balance_runs"
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    roster_version: Mapped[int] = mapped_column()
    fingerprint: Mapped[str] = mapped_column(String(64))
    inputs: Mapped[list] = mapped_column(JSON)
    settings: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class TeamRatingDraft(Base):
    __tablename__ = "team_rating_drafts"
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("balance_runs.id"))
    variant: Mapped[int] = mapped_column()
    edited: Mapped[bool] = mapped_column(default=False)


class TeamRatingSnapshot(Base):
    __tablename__ = "team_rating_snapshots"
    snapshot_id: Mapped[int] = mapped_column(ForeignKey("team_snapshots.id"), primary_key=True)
    data: Mapped[dict] = mapped_column(JSON)


class MatchResult(Base):
    __tablename__ = "match_results"
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), primary_key=True)
    completed: Mapped[bool] = mapped_column(default=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class ResultParticipant(Base):
    __tablename__ = "result_participants"
    __table_args__ = (
        CheckConstraint("team IN ('white', 'black')"),
        CheckConstraint("position IN ('field', 'keeper')"),
    )
    match_id: Mapped[int] = mapped_column(ForeignKey("match_results.match_id"), primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), primary_key=True)
    team: Mapped[str] = mapped_column(String(10))
    position: Mapped[str] = mapped_column(String(10))


class ResultGoal(Base):
    __tablename__ = "result_goals"
    __table_args__ = (
        CheckConstraint("team IN ('white', 'black')"),
        CheckConstraint("kind IN ('goal', 'own_goal')"),
        CheckConstraint("author_id IS NULL OR assist_id IS NULL OR author_id <> assist_id"),
        CheckConstraint("kind <> 'own_goal' OR assist_id IS NULL", name="ck_own_goal_no_assist"),
    )
    match_id: Mapped[int] = mapped_column(ForeignKey("match_results.match_id"), primary_key=True)
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    goal_order: Mapped[int | None] = mapped_column()
    team: Mapped[str] = mapped_column(String(10))
    kind: Mapped[str] = mapped_column(String(10))
    author_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    assist_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))


class Auction(Base):
    __tablename__ = "auctions"
    __table_args__ = (
        CheckConstraint("white_budget BETWEEN 0 AND 100 AND black_budget BETWEEN 0 AND 100"),
        CheckConstraint("white_captain <> black_captain"),
        CheckConstraint("white_limit >= 1 AND black_limit >= 1"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    roster_version: Mapped[int] = mapped_column()
    revision: Mapped[int] = mapped_column(default=1)
    status: Mapped[str] = mapped_column(String(20), default="active")
    white_captain: Mapped[int] = mapped_column(ForeignKey("players.id"))
    black_captain: Mapped[int] = mapped_column(ForeignKey("players.id"))
    white_budget: Mapped[int] = mapped_column(default=100)
    black_budget: Mapped[int] = mapped_column(default=100)
    white_limit: Mapped[int] = mapped_column()
    black_limit: Mapped[int] = mapped_column()
    state: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class AuctionLot(Base):
    __tablename__ = "auction_lots"
    __table_args__ = (
        UniqueConstraint("auction_id", "number"),
        CheckConstraint("white_bid IS NULL OR white_bid BETWEEN 0 AND 100"),
        CheckConstraint("black_bid IS NULL OR black_bid BETWEEN 0 AND 100"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    auction_id: Mapped[int] = mapped_column(ForeignKey("auctions.id"), index=True)
    registration_id: Mapped[int] = mapped_column(ForeignKey("registrations.id"))
    number: Mapped[int] = mapped_column()
    round: Mapped[int] = mapped_column()
    status: Mapped[str] = mapped_column(String(15), default="pending")
    white_bid: Mapped[int | None] = mapped_column()
    black_bid: Mapped[int | None] = mapped_column()
    winner: Mapped[str | None] = mapped_column(String(10))


class Prediction(Base):
    __tablename__ = "predictions"
    __table_args__ = (
        CheckConstraint("white_score BETWEEN 0 AND 200 AND black_score BETWEEN 0 AND 200"),
        CheckConstraint("revision >= 1"),
    )
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), primary_key=True)
    white_score: Mapped[int] = mapped_column()
    black_score: Mapped[int] = mapped_column()
    revision: Mapped[int] = mapped_column(default=1)
    approved_version: Mapped[int] = mapped_column()
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    scoring_version: Mapped[int] = mapped_column(default=2, server_default=text("2"))


class PredictionBaseline(Base):
    __tablename__ = "prediction_baselines"
    __table_args__ = (
        CheckConstraint("points_half >= 0"),
        CheckConstraint("predictions_count >= 0", name="ck_prediction_baseline_count"),
    )
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), primary_key=True)
    season: Mapped[str] = mapped_column(String(40), primary_key=True)
    points_half: Mapped[int] = mapped_column()
    predictions_count: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    source: Mapped[str] = mapped_column(String(250))


class PricingModel(Base):
    """A fitted score model for betting odds (see ``odds_model``); kept for every odds snapshot."""

    __tablename__ = "pricing_models"
    id: Mapped[int] = mapped_column(primary_key=True)
    data: Mapped[dict] = mapped_column(JSON)
    n_matches: Mapped[int] = mapped_column()
    # Latest completed result the model saw; a newer one triggers a refit.
    source_updated_at: Mapped[datetime] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class MatchOdds(Base):
    """Odds frozen for one approved line-up. Inputs make the prices reproducible."""

    __tablename__ = "match_odds"
    __table_args__ = (
        UniqueConstraint("match_id", "approved_version", name="uq_match_odds_version"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    approved_version: Mapped[int] = mapped_column()
    model_id: Mapped[int] = mapped_column(ForeignKey("pricing_models.id"))
    inputs: Mapped[dict] = mapped_column(JSON)
    markets: Mapped[list] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class Bet(Base):
    """A single or combination bet. Odds are fixed when it is placed; ``credited`` is what the
    bet has paid back so far, so a corrected result only posts the difference."""

    __tablename__ = "bets"
    __table_args__ = (
        CheckConstraint("status IN ('open', 'won', 'lost', 'void')", name="ck_bet_status"),
        CheckConstraint("stake > 0", name="ck_bet_stake"),
        CheckConstraint("odds >= 101", name="ck_bet_odds"),
        CheckConstraint("credited >= 0", name="ck_bet_credited"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    odds_id: Mapped[int] = mapped_column(ForeignKey("match_odds.id"))
    approved_version: Mapped[int] = mapped_column()
    selections: Mapped[list] = mapped_column(JSON)
    labels: Mapped[list] = mapped_column(JSON)
    stake: Mapped[int] = mapped_column(BigInteger)  # hundredths of a point
    odds: Mapped[int] = mapped_column()  # hundredths: 187 = 1.87
    status: Mapped[str] = mapped_column(String(5), default="open")
    credited: Mapped[int] = mapped_column(BigInteger, default=0)
    outcome: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    settled_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class PointRequest(Base):
    """Archived bonus point requests retained for audit history."""

    __tablename__ = "point_requests"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'approved', 'declined', 'cancelled')",
            name="ck_point_request_status",
        ),
        CheckConstraint("amount > 0", name="ck_point_request_amount"),
        Index(
            "uq_point_request_pending",
            "player_id",
            unique=True,
            sqlite_where=text("status = 'pending'"),
            postgresql_where=text("status = 'pending'"),
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    amount: Mapped[int] = mapped_column(BigInteger)  # hundredths of a point
    status: Mapped[str] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    decided_by: Mapped[int | None] = mapped_column(ForeignKey("players.id"))


class WalletEntry(Base):
    """One movement of betting points. A balance is the sum of its owner's entries.

    Amounts are hundredths of a point, signed from the player's side: a weekly freebet, a
    payout and a refund are positive, a stake is negative, and a correction after a changed
    result and an administrator's grant have either sign. Entries are never edited, so every balance and the bank can be
    recomputed from this table alone.
    """

    __tablename__ = "wallet_entries"
    __table_args__ = (
        UniqueConstraint("player_id", "freebet_week", name="uq_wallet_freebet_week"),
        CheckConstraint(
            "kind IN ('freebet', 'stake', 'payout', 'refund', 'correction', 'grant')",
            name="ck_wallet_entry_kind",
        ),
        CheckConstraint(
            "(kind = 'freebet' AND freebet_week IS NOT NULL) OR (kind <> 'freebet' AND freebet_week IS NULL)",
            name="ck_wallet_freebet_week",
        ),
        CheckConstraint(
            "(kind = 'stake' AND amount < 0) OR (kind IN ('freebet', 'payout', 'refund') AND amount >= 0) OR kind = 'correction' OR (kind = 'grant' AND amount <> 0)",
            name="ck_wallet_entry_sign",
        ),
        CheckConstraint(
            "(kind IN ('freebet', 'grant')) = (bet_id IS NULL)", name="ck_wallet_entry_bet"
        ),
        CheckConstraint(
            "(kind = 'grant') = (actor_id IS NOT NULL AND note IS NOT NULL)",
            name="ck_wallet_entry_grant",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    kind: Mapped[str] = mapped_column(String(10))
    amount: Mapped[int] = mapped_column(BigInteger)
    # ISO week in Moscow time ("2026-W46"); one freebet per player and week.
    freebet_week: Mapped[str | None] = mapped_column(String(8))
    bet_id: Mapped[int | None] = mapped_column(ForeignKey("bets.id"), index=True)
    # A grant is a manual change by an administrator, with its reason; never a sale of points.
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    note: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class ServiceHeartbeat(Base):
    __tablename__ = "service_heartbeats"
    name: Mapped[str] = mapped_column(String(30), primary_key=True)
    checked_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    succeeded_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    error: Mapped[str | None] = mapped_column(String(100))


class SkippedGameDay(Base):
    __tablename__ = "skipped_game_days"
    game_day: Mapped[str] = mapped_column(String(10), primary_key=True)
    reason: Mapped[str] = mapped_column(String(300))
    actor_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class ProfileClaim(Base):
    __tablename__ = "profile_claims"
    __table_args__ = (CheckConstraint("status IN ('pending', 'accepted', 'rejected')"),)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), primary_key=True)
    guest_id: Mapped[int] = mapped_column(ForeignKey("players.id"))
    status: Mapped[str] = mapped_column(String(15), default="pending")
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class QuizAccess(Base):
    __tablename__ = "quiz_access"
    id: Mapped[int] = mapped_column(primary_key=True)
    mode: Mapped[str] = mapped_column(String(12))
    hosts: Mapped[list[int]] = mapped_column(JSON)
    testers: Mapped[list[int]] = mapped_column(JSON)
    version: Mapped[int] = mapped_column()


class QuizTemplate(Base):
    __tablename__ = "quiz_templates"
    id: Mapped[int] = mapped_column(primary_key=True)
    version: Mapped[int] = mapped_column(default=1)
    definition: Mapped[dict] = mapped_column(JSON)


class QuizGame(Base):
    __tablename__ = "quiz_games"
    id: Mapped[int] = mapped_column(primary_key=True)
    template_id: Mapped[int] = mapped_column(ForeignKey("quiz_templates.id"))
    # The only active game occupies slot 1. Finished games have NULL.
    slot: Mapped[int | None] = mapped_column(unique=True)
    title: Mapped[str] = mapped_column(String(120))
    testing: Mapped[bool] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    version: Mapped[int] = mapped_column(default=1)
    snapshot: Mapped[dict] = mapped_column(JSON)
    state: Mapped[dict] = mapped_column(JSON)


class QuizTeam(Base):
    __tablename__ = "quiz_teams"
    __table_args__ = (UniqueConstraint("game_id", "name"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    game_id: Mapped[int] = mapped_column(ForeignKey("quiz_games.id"))
    name: Mapped[str] = mapped_column(String(60))
    captain: Mapped[int] = mapped_column(ForeignKey("players.id"))
    members: Mapped[list[int]] = mapped_column(JSON)
    sheets: Mapped[dict] = mapped_column(JSON, default=dict)


class QuizMedia(Base):
    __tablename__ = "quiz_media"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    mime: Mapped[str] = mapped_column(String(40))
    content: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
