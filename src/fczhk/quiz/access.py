from dataclasses import dataclass
from typing import Literal

from pydantic import Field
from sqlalchemy import select

from ..auth import is_owner
from ..models import Player, QuizAccess, QuizGame
from ..schemas import Payload
from ..services import DomainError, audit


class SettingsEdit(Payload):
    mode: Literal["hidden", "testing", "public"]
    hosts: list[int] = Field(max_length=1000)
    testers: list[int] = Field(max_length=1000)
    version: int = Field(ge=0)


@dataclass
class Access:
    player: Player
    settings: QuizAccess
    owner: bool
    delegated: bool = False

    @property
    def can_publish(self):
        return self.owner or (
            self.delegated and self.host and self.tester and self.settings.mode == "testing"
        )

    @property
    def host(self):
        return self.owner or self.player.id in self.settings.hosts

    @property
    def tester(self):
        return self.owner or self.player.id in self.settings.testers

    @property
    def visible(self):
        return (
            self.owner
            or self.settings.mode == "public"
            or (self.settings.mode == "testing" and self.tester)
        )

    def require(self, testing=False):
        if not self.visible or (testing and not self.tester):
            raise DomainError("Не найдено", 404)

    def require_host(self):
        if not self.host:
            raise DomainError("Только для ведущего", 403)

    def profile(self):
        if not self.visible:
            return {}
        return {
            "section": {"id": "quiz", "label": "Квизы"},
            "quiz": {
                "host": self.host,
                "tester": self.tester,
                "mode": self.settings.mode,
                **(
                    {"publish_version": self.settings.version}
                    if self.can_publish and not self.owner
                    else {}
                ),
            },
        }


def access(db, cfg, p):
    # A legacy football administrator must never implicitly unlock a new section.
    s = db.get(QuizAccess, 1) if cfg.owner_id else None
    if s is None:
        s = QuizAccess(id=1, mode="hidden", hosts=[], testers=[], version=0)
    delegated = bool(
        cfg.owner_id
        and cfg.quiz_publisher_id
        and p.telegram_id == cfg.quiz_publisher_id
        and p.merged_into is None
    )
    return Access(p, s, bool(cfg.owner_id) and is_owner(p, cfg), delegated)


def settings_data(s):
    return dict(mode=s.mode, hosts=s.hosts, testers=s.testers, version=s.version)


def publish_to_club(db, actor, settings):
    settings.mode = "public"
    settings.version += 1
    audit(db, actor.id, "quiz.access", **settings_data(settings))


def open_before_game(db, cfg, actor, version):
    """The delegate can only publish a closed test, never edit roles or an existing game."""
    current = db.get(QuizAccess, 1, with_for_update=True, populate_existing=True)
    player = db.get(Player, actor.id, populate_existing=True)
    if current is None or not player or not access(db, cfg, player).can_publish:
        raise DomainError("Нет права открыть доступ для клуба", 403)
    if current.version != version or current.mode != "testing":
        raise DomainError("Доступ изменился. Обновите страницу.", 409)
    if db.scalar(select(QuizGame.id).where(QuizGame.slot == 1)):
        raise DomainError("Сначала завершите текущую игру", 409)
    publish_to_club(db, player, current)
    return {"mode": current.mode, "version": current.version}


def locked_hidden_access(db, rights):
    """Serialize a private opening and publication with manual visibility changes."""
    if not rights.owner:
        raise DomainError("Только владелец может провести вступление", 403)
    current = db.get(QuizAccess, 1, with_for_update=True, populate_existing=True)
    if current is None:
        current = QuizAccess(id=1, mode="hidden", hosts=[], testers=[], version=0)
        db.add(current)
        db.flush()
    if current.mode != "hidden":
        raise DomainError("Для вступления выберите режим «Скрыто»", 409)
    return current


def change_access(db, actor, edit):
    current = db.get(QuizAccess, 1, with_for_update=True, populate_existing=True)
    if edit.version != (current.version if current else 0):
        raise DomainError("Настройки изменились. Обновите страницу.", 409)
    if edit.mode != "hidden":
        active = db.scalar(select(QuizGame.state).where(QuizGame.slot == 1))
        if active and active["phase"] == "opening":
            raise DomainError("Сначала откройте регистрацию на пульте или отмените вступление", 409)
    ids = set(edit.hosts + edit.testers)
    eligible = set(
        db.scalars(
            select(Player.id).where(
                Player.id.in_(ids), Player.telegram_id.is_not(None), Player.merged_into.is_(None)
            )
        )
    )
    if ids != eligible or actor.id in ids:
        raise DomainError("Выберите действующих участников клуба, кроме владельца")
    if current is None:
        current = QuizAccess(id=1)
        db.add(current)
    current.version = edit.version + 1
    current.mode = edit.mode
    current.hosts = sorted(set(edit.hosts))
    current.testers = sorted(set(edit.testers))
    audit(db, actor.id, "quiz.access", **settings_data(current))
    return settings_data(current)
