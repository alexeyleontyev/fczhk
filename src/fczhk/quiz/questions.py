"""Validated template format and deterministic, server-side grading."""

import re
from copy import deepcopy
from decimal import Decimal
from random import SystemRandom
from typing import Annotated, Literal

from pydantic import Field, model_validator

from ..schemas import Payload
from ..services import DomainError

Label = Annotated[str, Field(min_length=1, max_length=120)]
Text = Annotated[str, Field(min_length=1, max_length=500)]
Kind = Literal[
    "text", "number", "nearest", "single", "multiple", "pairs", "order", "commas", "parts", "wager"
]


def normalized(value):
    return " ".join(value.casefold().replace("ё", "е").split()).strip(" .!?")


def number(value):
    if re.fullmatch(r"[+-]?\d{1,15}([.,]\d{1,8})?", value):
        return Decimal(value.replace(",", "."))
    return None


def punctuation(text):
    # Number each selectable gap by the word on its left, starting at 1.
    words, keys = [], []
    for i, part in enumerate(text.split(",")):
        if i:
            keys.append(str(len(words)))
        words.extend(part.split())
    return words, keys


MediaType = Literal[
    "image/jpeg",
    "image/png",
    "image/webp",
    "audio/mpeg",
    "audio/ogg",
    "audio/mp4",
    "video/mp4",
    "video/webm",
]


class Media(Payload):
    id: str = Field(pattern=r"^[a-f0-9-]{36}$")
    mime: MediaType
    send_to_players: bool = Field(
        default=False, strict=True, exclude_if=lambda enabled: not enabled
    )

    @model_validator(mode="after")
    def video_setting(self):
        if self.send_to_players and not self.mime.startswith("video/"):
            raise ValueError("Настройка показа на устройствах игроков доступна только для видео")
        return self


class Question(Payload):
    kind: Kind = "text"
    prompt: str = Field(min_length=1, max_length=1000)
    solution: list[Annotated[str, Field(min_length=1, max_length=4000)]] = Field(
        min_length=1, max_length=30
    )
    options: list[Text] = Field(default_factory=list, max_length=30)
    items: list[Text] = Field(default_factory=list, max_length=30)
    media: list[Media] = Field(default_factory=list, max_length=6)
    explanation: str = Field(default="", max_length=1500)
    points: int = Field(default=1, ge=1, le=100, strict=True)
    penalty: int = Field(default=0, ge=0, le=100, strict=True)
    seconds: int = Field(default=0, ge=0, le=7200, strict=True)
    all_or_nothing: bool = False

    @model_validator(mode="after")
    def consistent(self):
        keys = self.solution
        if self.kind != "commas" and any(len(x) > 500 for x in keys):
            raise ValueError("Сократите каждый ответ до 500 символов")
        if self.kind in ("number", "nearest", "single", "commas") and len(keys) != 1:
            raise ValueError("Нужен один правильный ответ")
        if self.kind in ("number", "nearest") and number(keys[0]) is None:
            raise ValueError("Укажите число")
        if self.kind in ("text", "wager") and any(not normalized(x) for x in keys):
            raise ValueError("Введите непустые варианты ответа")
        if self.kind in ("pairs", "parts"):
            if len(self.items) != len(keys) or len(keys) < 2:
                raise ValueError("Каждой строке нужен ответ, минимум две строки")
            if len(set(self.items)) != len(self.items):
                raise ValueError("Названия строк должны различаться")
        if self.kind in ("single", "multiple", "order", "pairs"):
            options = self.options if self.kind in ("single", "multiple") else keys + self.options
            if len(set(options)) != len(options) or len(options) < 2 or len(set(keys)) != len(keys):
                raise ValueError("Нужны разные варианты, минимум два")
            if not set(keys).issubset(options):
                raise ValueError("Правильный ответ должен быть среди вариантов")
        if self.kind == "commas":
            words, gaps = punctuation(keys[0])
            if not gaps or any(not part.strip() for part in keys[0].split(",")) or len(words) > 500:
                raise ValueError("Введите текст с запятыми между словами, до 500 слов")
            self.points, self.penalty = 1, 1
        if self.kind not in ("single", "multiple", "pairs") and self.options:
            raise ValueError("Уберите лишние варианты")
        if self.kind not in ("pairs", "parts") and self.items:
            raise ValueError("Уберите лишние строки")
        return self


class Round(Payload):
    title: Label
    rules: str = Field(default="", max_length=1000)
    mode: Literal["question", "round", "combined", "manual"] = "question"
    seconds: int = Field(default=30, ge=1, le=7200, strict=True)
    total: int = Field(default=300, ge=1, le=14400, strict=True)
    extra: int = Field(default=60, ge=0, le=3600, strict=True)
    intro_seconds: int = Field(default=0, ge=0, le=3600, strict=True)
    reveal_seconds: int = Field(default=0, ge=0, le=3600, strict=True)
    break_seconds: int = Field(default=0, ge=0, le=3600, strict=True)
    auto: bool = False
    questions: list[Question] = Field(min_length=1, max_length=50)


class Definition(Payload):
    title: Label
    individual: bool = False
    rounds: list[Round] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def bounded(self):
        if sum(len(r.questions) for r in self.rounds) > 200:
            raise ValueError("Допустимо до 200 вопросов")
        return self


def prepare(definition):
    snapshot = deepcopy(definition)
    random = SystemRandom()
    for r in snapshot["rounds"]:
        for q in r["questions"]:
            if q["kind"] in ("pairs", "order"):
                q["options"].extend(q["solution"])
            if q["kind"] in ("pairs", "order", "single", "multiple"):
                random.shuffle(q["options"])
            if q["kind"] == "commas":
                q["words"], q["solution"] = punctuation(q["solution"][0])
    return snapshot


def visible_media(q, *, presentation: bool, player: bool):
    # Older templates and saved games have no flag. Only explicit opt-in authorizes players.
    return [
        m
        for m in q["media"]
        if not m["mime"].startswith("video/")
        or presentation
        or (player and m.get("send_to_players") is True)
    ]


def public_question(q, reveal, *, presentation=False, player=False):
    data = {k: v for k, v in q.items() if k not in ("solution", "explanation")}
    data["media"] = visible_media(q, presentation=presentation, player=player)
    if reveal:
        data.update(solution=q["solution"], explanation=q["explanation"])
    return data


def validate_answer(q, values, stake, available):
    kind = q["kind"]
    if stake and kind != "wager":
        raise DomainError("В этом вопросе нет ставки")
    if kind == "wager" and (stake > available or (values and not stake)):
        raise DomainError("Проверьте размер ставки и свободный остаток")
    if not values:
        return
    filled = [v for v in values if v]
    if kind in ("single", "text", "number", "nearest", "wager") and len(values) != 1:
        raise DomainError("Нужен один ответ")
    if kind in ("number", "nearest") and number(values[0]) is None:
        raise DomainError("Введите число")
    if kind in ("pairs", "parts") and len(values) != len(q["items"]):
        raise DomainError("Количество строк изменилось")
    if kind not in ("pairs", "parts") and values != filled:
        raise DomainError("Пустой ответ")
    if kind in ("single", "multiple", "order", "pairs", "commas"):
        allowed = (
            {str(i) for i in range(1, len(q["words"]))} if kind == "commas" else set(q["options"])
        )
        if not set(filled) <= allowed or len(filled) != len(set(filled)):
            raise DomainError("Проверьте выбранные варианты")


def grade(q, entry, closest=None):
    value, key, kind = entry["value"], q["solution"], q["kind"]
    if not any(value):
        return 0
    if kind == "commas":
        return len(set(value) & set(key)) - len(set(value) - set(key))
    if kind in ("pairs", "parts"):
        hits = sum(
            bool(a) and (a == b if kind == "pairs" else normalized(a) == normalized(b))
            for a, b in zip(value, key, strict=True)
        )
        if not q["all_or_nothing"]:
            return hits * q["points"] - (sum(bool(a) for a in value) - hits) * q["penalty"]
        correct = hits == len(key)
    elif kind in ("text", "wager"):
        correct = normalized(value[0]) in {normalized(k) for k in key}
        if kind == "wager":
            return entry["stake"] if correct else -entry["stake"]
    elif kind in ("nearest", "number"):
        distance = abs(number(value[0]) - number(key[0]))
        correct = distance == (closest if kind == "nearest" else 0)
    elif kind == "multiple":
        correct = set(value) == set(key)
    else:
        correct = value == key
    return q["points"] if correct else -q["penalty"]
