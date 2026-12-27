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
Reward = Annotated[int, Field(ge=1, le=100, strict=True)]
Penalty = Annotated[int, Field(ge=0, le=100, strict=True)]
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
    on_answer: bool = Field(default=False, strict=True, exclude_if=lambda enabled: not enabled)
    autoplay: bool = Field(default=False, strict=True, exclude_if=lambda enabled: not enabled)
    send_to_players: bool = Field(
        default=False, strict=True, exclude_if=lambda enabled: not enabled
    )

    @model_validator(mode="after")
    def playback_settings(self):
        if self.send_to_players and not self.mime.startswith(("video/", "audio/")):
            raise ValueError("Настройка показа на устройствах игроков доступна для видео и аудио")
        if self.autoplay and not self.mime.startswith(("audio/", "video/")):
            raise ValueError("Автозапуск доступен для аудио и видео")
        return self


class Question(Payload):
    kind: Kind = "text"
    prompt: str = Field(min_length=1, max_length=1000)
    solution: list[Annotated[str, Field(min_length=1, max_length=4000)]] = Field(
        min_length=1, max_length=30
    )
    options: list[Text] = Field(default_factory=list, max_length=30)
    shuffle_options: bool = Field(default=True, strict=True, exclude_if=lambda enabled: enabled)
    fixed_stakes: bool = Field(default=False, strict=True, exclude_if=lambda enabled: not enabled)
    items: list[Text] = Field(default_factory=list, max_length=30)
    part_aliases: list[Annotated[list[Text], Field(max_length=30)]] = Field(
        default_factory=list, max_length=30, exclude_if=lambda aliases: not aliases
    )
    media: list[Media] = Field(default_factory=list, max_length=6)
    explanation: str = Field(default="", max_length=1500)
    host_note: str = Field(default="", max_length=1500, exclude_if=lambda v: not v)
    answer_chat: str = Field(default="", max_length=1500, exclude_if=lambda v: not v)
    points: Reward = 1
    penalty: Penalty = 0
    missed_penalty: Penalty | None = Field(default=None, exclude_if=lambda value: value is None)
    comma_slots: list[Annotated[int, Field(ge=1, strict=True)]] | None = Field(
        default=None, min_length=1, max_length=499, exclude_if=lambda value: value is None
    )
    seconds: int = Field(default=0, ge=0, le=7200, strict=True)
    all_or_nothing: bool = False
    per_position: bool = Field(default=False, strict=True, exclude_if=lambda enabled: not enabled)

    @model_validator(mode="after")
    def consistent(self):
        keys = self.solution
        if self.per_position and (self.kind != "order" or self.all_or_nothing):
            raise ValueError("Баллы за позиции доступны только для порядка с частичным зачётом")
        if self.fixed_stakes:
            if self.kind != "single" or self.penalty:
                raise ValueError("Для ставок нужен один вариант ответа без отдельного штрафа")
            if "points" not in self.model_fields_set:
                self.points = 2
        if not self.shuffle_options and self.kind not in ("single", "multiple"):
            raise ValueError("Зафиксировать порядок можно только для вопросов с выбором ответа")
        if self.part_aliases and (
            self.kind != "parts"
            or len(self.part_aliases) != len(keys)
            or any(not normalized(a) for row in self.part_aliases for a in row)
        ):
            raise ValueError("Укажите варианты для каждой части ответа или оставьте список пустым")
        stages = [m.on_answer for m in self.media if m.autoplay]
        if len(set(stages)) != len(stages):
            raise ValueError(
                "Можно автоматически запустить только один файл на вопрос и один на ответ"
            )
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
            if self.comma_slots is not None:
                slots = set(self.comma_slots)
                if len(slots) != len(self.comma_slots) or max(slots) >= len(words):
                    raise ValueError("Укажите разные места для запятых между словами")
                if not set(map(int, gaps)) <= slots:
                    raise ValueError("Отметьте все места, где в исходном тексте стоят запятые")
                # The order sent to players must never distinguish keys from distractors.
                self.comma_slots = sorted(slots)
            if "penalty" not in self.model_fields_set:
                self.penalty = 1
            if self.missed_penalty is None:
                self.missed_penalty = 1
        elif self.missed_penalty is not None or self.comma_slots is not None:
            raise ValueError("Места для запятых и штраф за пропуск доступны только для запятых")
        if self.kind not in ("single", "multiple", "pairs") and self.options:
            raise ValueError("Уберите лишние варианты")
        if self.kind not in ("pairs", "parts") and self.items:
            raise ValueError("Уберите лишние строки")
        return self


class Round(Payload):
    title: Label
    review_mode: Literal["optional", "repeat", "direct", "compare", "gradual"] = Field(
        default="optional", exclude_if=lambda value: value == "optional"
    )
    intro_video: Media | None = Field(default=None, exclude_if=lambda value: value is None)
    outro_video: Media | None = Field(default=None, exclude_if=lambda value: value is None)
    rules: str = Field(default="", max_length=1000)
    mode: Literal["question", "round", "combined", "manual"] = "question"
    seconds: int = Field(default=30, ge=1, le=7200, strict=True)
    total: int = Field(default=300, ge=1, le=14400, strict=True)
    extra: int = Field(default=60, ge=0, le=3600, strict=True)
    intro_seconds: int = Field(default=0, ge=0, le=3600, strict=True)
    reveal_seconds: int = Field(default=0, ge=0, le=3600, strict=True)
    break_seconds: int = Field(default=0, ge=0, le=3600, strict=True)
    auto: bool = False
    show_round_scores: bool = Field(default=False, strict=True, exclude_if=lambda v: not v)
    show_totals: bool | None = Field(default=None, strict=True, exclude_if=lambda v: v is None)
    questions: list[Question] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def check_videos(self):
        for clip in (self.intro_video, self.outro_video):
            if clip and (not clip.mime.startswith("video/") or clip.on_answer):
                raise ValueError("Для вступления и завершения выберите видео без привязки к ответу")
        return self


class Slide(Payload):
    image: Media
    note: str = Field(default="", max_length=3000)

    @model_validator(mode="after")
    def image_only(self):
        if not self.image.mime.startswith("image/") or self.image.on_answer:
            raise ValueError("Для слайда выберите изображение PNG, JPEG или WebP")
        return self


class Definition(Payload):
    title: Label
    individual: bool = False
    slides: list[Slide] = Field(default_factory=list, max_length=60, exclude_if=lambda v: not v)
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
            if (
                r.get("review_mode") == "compare"
                and len(q["media"]) == 2
                and all(m["mime"].startswith("image/") for m in q["media"])
                and sum(bool(m.get("on_answer")) for m in q["media"]) == 1
            ):
                q["compare_images"] = True
                q["media"].sort(key=lambda m: bool(m.get("on_answer")))
            if q["kind"] in ("pairs", "order"):
                q["options"].extend(q["solution"])
            if q["kind"] in ("pairs", "order") or (
                q["kind"] in ("single", "multiple") and q.get("shuffle_options", True)
            ):
                random.shuffle(q["options"])
            if q["kind"] == "commas":
                q["words"], q["solution"] = punctuation(q["solution"][0])
    return snapshot


def visible_media(q, *, presentation: bool, player: bool, reveal: bool = False):
    # A dedicated reveal replaces the question's files as a set, before device filtering.
    answer_files = reveal and any(m.get("on_answer") for m in q["media"])
    return [
        m
        for m in q["media"]
        if (bool(m.get("on_answer")) == answer_files or (reveal and q.get("compare_images")))
        and (
            m["mime"].startswith("image/")
            or presentation
            or (player and m.get("send_to_players") is True)
        )
    ]


def public_question(q, reveal, *, presentation=False, player=False, host=False, through=None):
    data = {
        k: v
        for k, v in q.items()
        if k not in ("solution", "explanation", "part_aliases", "host_note", "answer_chat")
    }
    data["media"] = visible_media(q, presentation=presentation, player=player, reveal=reveal)
    if host and q.get("host_note"):
        data["host_note"] = q["host_note"]
    if reveal:
        solution = q["solution"]
        if through is not None:
            data["solution"] = [gap for gap in solution if int(gap) <= through]
            return data
        if q.get("answer_chat"):
            data["answer_chat"] = q["answer_chat"]
        if q["kind"] == "text" and (
            q.get("answer_chat") or any(m.get("on_answer") for m in q["media"])
        ):
            # Alternative spellings of a name are grading keys, not separate answers.
            solution = solution[:1]
        data.update(solution=solution, explanation=q["explanation"])
    return data


def validate_answer(q, values, stake, available):
    kind = q["kind"]
    if q.get("fixed_stakes"):
        if (values or stake) and stake not in (2, 4):
            raise DomainError("Выберите ставку 2 или 4")
    elif stake and kind != "wager":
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
        if kind == "commas":
            allowed = {str(i) for i in q.get("comma_slots", range(1, len(q["words"])))}
        else:
            allowed = set(q["options"])
        if not set(filled) <= allowed or len(filled) != len(set(filled)):
            raise DomainError("Проверьте выбранные варианты")


def grade(q, entry, closest=None):
    value, key, kind = entry["value"], q["solution"], q["kind"]
    if kind == "commas":
        chosen, correct = set(value), set(key)
        # Snapshots made before missed commas were configurable had no such penalty.
        return (
            len(chosen & correct) * q["points"]
            - len(chosen - correct) * q["penalty"]
            - len(correct - chosen) * q.get("missed_penalty", 0)
        )
    if not any(value):
        return 0
    if kind == "order" and q.get("per_position"):
        # An unfinished sequence can still have correct positions at the start.
        hits = sum(a == b for a, b in zip(value, key, strict=False))
        return hits * q["points"] - (len(value) - hits) * q["penalty"]
    if kind in ("pairs", "parts"):
        if kind == "pairs":
            hits = sum(a == b for a, b in zip(value, key, strict=True))
        else:
            aliases = q.get("part_aliases") or [()] * len(key)
            hits = sum(
                normalized(a) in map(normalized, (b, *variants))
                for a, b, variants in zip(value, key, aliases, strict=True)
                if a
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
    if q.get("fixed_stakes"):
        return q["points"] + entry["stake"] if correct else -entry["stake"]
    return q["points"] if correct else -q["penalty"]
