"""One locked game per transaction. Deadlines survive restarts and idle clients."""

from copy import deepcopy
from typing import Literal

from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from .. import db as clock
from ..models import Player, QuizGame, QuizTeam
from ..schemas import Payload, Version
from ..services import DomainError, audit
from .access import access, locked_hidden_access, settings_data
from .questions import (
    Penalty,
    Reward,
    grade,
    number,
    public_question,
    validate_answer,
    visible_media,
)


class TeamEdit(Payload):
    action: Literal["create", "join", "leave", "captain"]
    name: str = Field(default="", max_length=60)
    team_id: int | None = None
    player_id: int | None = None


class Control(Version):
    action: Literal[
        "previous_slide",
        "next_slide",
        "register",
        "next",
        "pause",
        "resume",
        "add",
        "set",
        "close",
        "cancel",
        "present",
        "recap",
        "finish_commas",
        "show_scores",
        "hide_scores",
        "show_round_scores",
        "hide_round_scores",
    ]
    question: int = Field(default=0, ge=0)
    seconds: int = Field(default=0, ge=-14400, le=14400)
    timer: Literal["deadline", "limit"] = "deadline"


class CommaRate(Payload):
    question: int = Field(ge=0, le=49, strict=True)
    points: Reward
    penalty: Penalty
    missed_penalty: Penalty


class CommaScoring(Version):
    rates: list[CommaRate] = Field(min_length=1, max_length=50)


class VideoCommand(Version):
    media_id: str = Field(pattern=r"^[a-f0-9-]{36}$")
    playing: bool = Field(strict=True)
    position: float = Field(ge=0, le=86400, allow_inf_nan=False)


class Answer(Payload):
    round: int = Field(ge=0)
    question: int = Field(ge=0)
    revision: int = Field(ge=0)
    value: list[str] = Field(max_length=500)
    stake: int = Field(default=0, ge=0, le=1000000)


class Submission(Payload):
    round: int = Field(ge=0)
    submitted: bool = Field(strict=True)


class Mark(Version):
    question: int = Field(ge=0)
    team_ids: list[int] = Field(min_length=1, max_length=500)
    score: int = Field(ge=-1000000, le=1000000)


def initial(*, opening=False):
    return dict(
        phase="opening" if opening else "lobby",
        round=0,
        index=0,
        presented=0,
        submitted=[],
        deadline=None,
        limit=None,
        paused_at=None,
    )


def conflict(message="Состояние игры изменилось. Повторите действие."):
    raise DomainError(message, 409)


def empty():
    return dict(value=[], stake=0, revision=0)


def total(team, before):
    return sum(
        a.get("score", 0)
        for r, sheet in team.sheets.items()
        if int(r) < before
        for a in sheet.values()
    )


class Run:
    def __init__(self, db, rights, game_id):
        game = db.get(QuizGame, game_id, with_for_update=True, populate_existing=True)
        if (
            not game
            or game.state["phase"] == "cancelled"
            or (game.state["phase"] == "opening" and not rights.owner)
        ):
            raise DomainError("Не найдено", 404)
        rights.require(game.testing)
        self.db, self.rights, self.game = db, rights, game
        self.s = game.state
        self.rounds = game.snapshot["rounds"]
        self.teams = list(
            db.scalars(select(QuizTeam).where(QuizTeam.game_id == game.id).order_by(QuizTeam.id))
        )
        self.at = clock.now().timestamp()
        self.tick()

    @property
    def current(self):
        return self.rounds[self.s["round"]]

    @property
    def questions(self):
        return self.current["questions"]

    def team_of(self, pid):
        return next((t for t in self.teams if pid in t.members), None)

    def sheet(self, team):
        return team.sheets.get(str(self.s["round"]), {})

    def edit_sheet(self, team):
        flag_modified(team, "sheets")
        return team.sheets.setdefault(str(self.s["round"]), {})

    def team_edit(self, cfg, edit):
        actor = self.rights.player
        pid = actor.id if edit.player_id is None else edit.player_id
        if pid != actor.id or edit.action == "captain":
            self.rights.require_host()
        if self.s["phase"] != "lobby" and not (self.game.slot and edit.action == "captain"):
            conflict("Составы уже зафиксированы")
        player = self.db.get(Player, pid)
        if not player or player.merged_into or not player.telegram_id:
            raise DomainError("Участник не найден", 404)
        access(self.db, cfg, player).require(self.game.testing)
        previous = self.team_of(pid)
        target = next((t for t in self.teams if t.id == edit.team_id), None)
        solo = self.game.snapshot["individual"]
        if edit.action == "captain":
            if not target or target != previous:
                conflict("Назначьте капитаном участника этой команды")
            target.captain = pid
        elif edit.action == "create":
            name = player.alias if solo else edit.name
            if (
                previous
                or not name
                or any(t.name.casefold() == name.casefold() for t in self.teams)
            ):
                conflict("Проверьте название и участие в другой команде")
            self.db.add(QuizTeam(game_id=self.game.id, name=name, captain=pid, members=[pid]))
        else:
            if edit.action == "join":
                if solo or target is None or previous == target:
                    conflict("Невозможно присоединиться к команде")
                target.members = [*target.members, pid]
            elif not previous:
                conflict("Игрок уже покинул команду")
            if previous:
                previous.members = [p for p in previous.members if p != pid]
                if not previous.members:
                    self.db.delete(previous)
                elif previous.captain == pid:
                    previous.captain = previous.members[0]
        self.game.version += 1

    def active_team(self, round_index):
        s = self.s
        team = self.team_of(self.rights.player.id)
        if not team or team.captain != self.rights.player.id:
            raise DomainError("Ответы отправляет только капитан", 403)
        if (
            s["phase"] not in ("play", "extra")
            or s["paused_at"] is not None
            or round_index != s["round"]
        ):
            conflict("Приём ответов на этот вопрос закрыт")
        return team

    def submit(self, body):
        team = self.active_team(body.round)
        if self.s["index"] + 1 != len(self.questions) and self.s["phase"] != "extra":
            conflict("Остались неоткрытые вопросы")
        ids = set(self.s["submitted"])
        if body.submitted:
            ids.add(team.id)
        else:
            ids.discard(team.id)
        self.s["submitted"] = sorted(ids)
        flag_modified(self.game, "state")

    def answer(self, body):
        team = self.active_team(body.round)
        if body.question > self.s["index"] or team.id in self.s["submitted"]:
            conflict("Вопрос недоступен или бланк уже сдан")
        sheet = self.edit_sheet(team)
        key = str(body.question)
        old = sheet.get(key, empty())
        if old["revision"] != body.revision:
            if (old["value"], old["stake"]) == (body.value, body.stake):
                return old
            conflict("Бланк уже изменён. Проверьте сохранённый ответ.")
        reserved = sum(
            a["stake"]
            for i, a in sheet.items()
            if i != key and self.questions[int(i)]["kind"] == "wager"
        )
        available = max(0, total(team, self.s["round"]) - reserved)
        if any(len(x) > 500 for x in body.value):
            raise DomainError("Ответ слишком длинный")
        validate_answer(self.questions[body.question], body.value, body.stake, available)
        sheet[key] = dict(value=body.value, stake=body.stake, revision=old["revision"] + 1)
        return sheet[key]

    def change(self, phase, **updates):
        self.s.pop("video", None)
        self.s.pop("board_scores", None)
        if phase == "intro":
            self.s.pop("round_scores", None)
        self.s.update(phase=phase, deadline=None, limit=None, paused_at=None)
        self.s.update(updates)
        self.s.pop("comma_started", None)
        if (
            phase == "reveal"
            and self.current.get("review_mode") == "gradual"
            and self.questions[self.s["index"]]["kind"] == "commas"
        ):
            self.s["comma_started"] = self.at
        clip = self.round_video()
        if clip and clip.get("autoplay"):
            self.playback(clip["id"])
        elif phase in ("play", "reveal"):
            for media in self.presented_media():
                if media.get("autoplay") and bool(media.get("on_answer")) == (phase == "reveal"):
                    self.playback(media["id"])
                    break
        # Rules, discussion and intermission timers cue the host, never reveal content.
        advisory = {"intro": "intro_seconds", "reveal": "reveal_seconds", "table": "break_seconds"}
        if not clip and phase in advisory and (seconds := self.current.get(advisory[phase])):
            self.s["deadline"] = self.at + seconds
        flag_modified(self.game, "state")
        self.game.version += 1

    def show(self, index, at):
        r = self.current
        duration = self.questions[index]["seconds"] or r["seconds"]
        limit = self.s["limit"]
        if index == 0 and r["mode"] in ("combined", "round"):
            limit = at + r["total"]
        deadline = at + duration if r["mode"] in ("combined", "question") else None
        if r["mode"] == "round":
            index = len(self.questions) - 1
        self.change(
            "play",
            index=index,
            presented=0 if r["mode"] == "round" else index,
            deadline=deadline,
            limit=limit,
        )

    def extra(self, at):
        if self.current["extra"]:
            self.change("extra", deadline=at + self.current["extra"])
        else:
            self.close()

    def close(self):
        for i, q in enumerate(self.questions):
            key = str(i)
            closest = None
            if q["kind"] == "nearest":
                distances = [
                    abs(number(a["value"][0]) - number(q["solution"][0]))
                    for t in self.teams
                    if (a := self.sheet(t).get(key)) and a["value"]
                ]
                closest = min(distances, default=None)
            for team in self.teams:
                entry = self.edit_sheet(team).setdefault(key, empty())
                # Ending a round early must not penalize questions nobody could answer.
                entry["score"] = grade(q, entry, closest) if i <= self.s["index"] else 0
        self.change("review", index=len(self.questions) - 1)

    def tick(self):
        s = self.s
        if s["paused_at"] is not None:
            return
        # Replay elapsed transitions at their scheduled timestamps, not the poll time.
        while s["phase"] == "play":
            deadline, limit = s["deadline"], s["limit"]
            last = s["index"] == len(self.questions) - 1
            if (
                deadline
                and deadline <= self.at
                and (not limit or deadline < limit)
                and (last or self.current["auto"])
            ):
                if last:
                    self.extra(deadline)
                else:
                    self.show(s["index"] + 1, deadline)
            elif limit and limit <= self.at:
                self.extra(limit)
            else:
                break
        if s["phase"] == "extra" and s["deadline"] <= self.at:
            self.close()

    def comma_progress(self):
        s = self.s
        if "comma_started" not in s:
            return None
        q = self.questions[s["index"]]
        slots = q.get("comma_slots", range(1, len(q["words"])))
        # Count every selectable gap, including the ones that stay empty.
        now = s["paused_at"] if s["paused_at"] is not None else self.at
        started = s["comma_started"]
        shown = (
            len(slots) if started is None else min(len(slots), max(0, int((now - started) / 0.6)))
        )
        next_at = started + (shown + 1) * 0.6 if shown < len(slots) else None
        return dict(
            shown=shown, total=len(slots), next_at=next_at, through=slots[shown - 1] if shown else 0
        )

    def start_answer(self, index):
        if self.current.get("review_mode") == "repeat":
            self.change("recap", index=index, presented=index)
        else:
            self.change("reveal", index=index)

    def next(self):
        s, phase = self.s, self.s["phase"]
        if phase == "lobby":
            if not self.teams:
                conflict("Сначала соберите хотя бы одну команду")
            self.change("intro")
        elif phase == "intro":
            self.show(0, self.at)
        elif phase == "play":
            if s["index"] + 1 < len(self.questions):
                self.show(s["index"] + 1, self.at)
            else:
                self.extra(self.at)
        elif phase == "extra":
            self.close()
        elif phase == "review":
            self.start_answer(0)
        elif phase == "recap":
            self.change("reveal", index=s["index"])
        elif phase == "reveal":
            if s["index"] + 1 < len(self.questions):
                self.start_answer(s["index"] + 1)
            else:
                self.change("table")
        elif phase == "table":
            if s["round"] + 1 < len(self.rounds):
                self.change("intro", round=s["round"] + 1, index=0, presented=0, submitted=[])
            else:
                self.change("finished")
                self.game.slot = None
        else:
            conflict()

    def control(self, cmd):
        self.rights.require_host()
        if self.game.version != cmd.version or not self.game.slot:
            conflict()
        s = self.s
        action = cmd.action
        paused = s["paused_at"] is not None
        if action == "cancel":
            self.change("cancelled")
            self.game.slot = None
        elif s["phase"] == "opening":
            self.opening_control(action)
        elif action in ("show_scores", "hide_scores"):
            # Presentation only. Leave timers, media, scoring and player sheets untouched.
            if action == "show_scores":
                s["board_scores"] = True
            else:
                s.pop("board_scores", None)
            flag_modified(self.game, "state")
            self.game.version += 1
        elif action in ("show_round_scores", "hide_round_scores"):
            if s["phase"] == "lobby":
                conflict()
            s["round_scores"] = action == "show_round_scores"
            flag_modified(self.game, "state")
            self.game.version += 1
        elif action == "finish_commas" and s.get("comma_started") is not None:
            s["comma_started"] = None
            flag_modified(self.game, "state")
            self.game.version += 1
        elif (
            action == "recap"
            and not paused
            and self.current.get("review_mode", "optional") in ("optional", "repeat")
        ):
            # Closed sheets, original question media, no autoplay or answer timer.
            if s["phase"] == "review":
                question = 0
            elif s["phase"] == "reveal" and s["index"] + 1 < len(self.questions):
                question = s["index"] + 1
            else:
                conflict()
            self.change("recap", index=question, presented=question)
        elif action == "next" and not paused:
            if (progress := self.comma_progress()) and progress["next_at"]:
                conflict("Дождитесь конца разбора или откройте все запятые")
            self.next()
        elif s["phase"] not in ("play", "extra") and (
            s["deadline"] is None or action not in ("resume", "pause", "add", "set")
        ):
            conflict()
        elif action == "close":
            self.close()
        else:
            if action == "present" and cmd.question <= s["index"]:
                self.s.pop("video", None)
                s.pop("board_scores", None)
                s["presented"] = cmd.question
            elif action == "pause" and not paused:
                s["paused_at"] = self.at
            elif action == "resume" and paused:
                for key in ("deadline", "limit", "comma_started"):
                    if s.get(key) is not None:
                        s[key] += self.at - s["paused_at"]
                s["paused_at"] = None
            elif action in ("set", "add") and s[cmd.timer] is not None:
                at = s["paused_at"] if paused else self.at
                remaining = cmd.seconds + (max(0, s[cmd.timer] - at) if action == "add" else 0)
                if not 0 < remaining <= 86400:
                    raise DomainError("Укажите положительный остаток времени до 24 часов")
                s[cmd.timer] = at + remaining
            else:
                conflict()
            flag_modified(self.game, "state")
            self.game.version += 1
        audit(
            self.db,
            self.rights.player.id,
            "quiz.control",
            game=self.game.id,
            command=cmd.model_dump(),
        )

    def opening_control(self, action):
        # A reserved slot has no teams or timers. Only an explicit confirmation
        # on the last slide can publish the section, in the same transaction.
        index = self.s["index"]
        count = len(self.game.snapshot["slides"])
        if action == "register" and index == count - 1 and not self.game.testing:
            settings = locked_hidden_access(self.db, self.rights)
            settings.mode = "public"
            settings.version += 1
            audit(self.db, self.rights.player.id, "quiz.access", **settings_data(settings))
            self.change("lobby", index=0)
        elif action == "next_slide" and index + 1 < count:
            self.change("opening", index=index + 1)
        elif action == "previous_slide" and index > 0:
            self.change("opening", index=index - 1)
        else:
            conflict()

    def set_comma_scoring(self, cmd: CommaScoring):
        self.rights.require_host()
        if self.game.version != cmd.version or self.s["phase"] != "intro":
            conflict("Баллы можно менять только до открытия текущего раунда. Обновите пульт.")
        expected = [i for i, q in enumerate(self.questions) if q["kind"] == "commas"]
        if sorted(rate.question for rate in cmd.rates) != expected:
            raise DomainError("Проверьте список заданий с запятыми")
        for rate in cmd.rates:
            self.questions[rate.question].update(rate.model_dump(exclude={"question"}))
        flag_modified(self.game, "snapshot")
        self.game.version += 1
        audit(
            self.db,
            self.rights.player.id,
            "quiz.comma_scoring",
            game=self.game.id,
            round=self.s["round"],
            rates=[rate.model_dump() for rate in cmd.rates],
        )

    def round_video(self):
        # Closing the sheets and starting the outro is one transition. The host can
        # grade immediately, while only a manual next action publishes the first answer.
        key = {"intro": "intro_video", "review": "outro_video"}.get(self.s["phase"])
        return self.current.get(key) if key else None

    def presented_media(self):
        if self.s["phase"] in ("intro", "review"):
            clip = self.round_video()
            return [clip] if clip else []
        reveal = self.s["phase"] == "reveal"
        index = self.s["index"] if reveal else self.s["presented"]
        return visible_media(self.questions[index], presentation=True, player=False, reveal=reveal)

    def playback(self, media_id, playing=True, position=0):
        # Leave time for the board to receive the signal and buffer the clip.
        self.s["video"] = dict(
            media_id=media_id,
            playing=playing,
            position=position,
            at=self.at + (1.5 if playing else 0),
        )

    def video(self, cmd: VideoCommand):
        self.rights.require_host()
        s = self.s
        if self.game.version != cmd.version or (
            s["phase"] not in ("play", "extra", "recap", "reveal") and not self.round_video()
        ):
            conflict()
        if not any(
            m["id"] == cmd.media_id and m["mime"].startswith(("video/", "audio/"))
            for m in self.presented_media()
        ):
            raise DomainError("Файл недоступен на текущем экране", 404)
        self.playback(cmd.media_id, cmd.playing, cmd.position)
        self.game.version += 1
        flag_modified(self.game, "state")

    def mark(self, cmd):
        self.rights.require_host()
        if (
            cmd.version != self.game.version
            or self.s["phase"] not in ("review", "reveal")
            or cmd.question >= len(self.questions)
        ):
            conflict()
        teams = [t for t in self.teams if t.id in cmd.team_ids]
        if len(teams) != len(cmd.team_ids):
            conflict()
        for team in teams:
            entry = self.edit_sheet(team)[str(cmd.question)]
            audit(
                self.db,
                self.rights.player.id,
                "quiz.score",
                game=self.game.id,
                team=team.id,
                round=self.s["round"],
                question=cmd.question,
                previous=entry["score"],
                score=cmd.score,
            )
            entry["score"] = cmd.score
        self.game.version += 1

    def visible_questions(self):
        phase = self.s["phase"]
        if phase in ("opening", "lobby", "intro"):
            return []
        if phase in ("play", "extra"):
            return self.questions[: self.s["index"] + 1]
        return self.questions

    def revealed(self, index, *, host=False):
        phase = self.s["phase"]
        return (
            phase in ("table", "finished")
            or (host and phase in ("review", "reveal"))
            or (phase == "recap" and index < self.s["index"])
            or (phase == "reveal" and index <= self.s["index"])
        )

    def view(self, display):
        s = self.s
        host = display == "host"
        if host:
            self.rights.require_host()
        if s["phase"] == "opening":
            slides = self.game.snapshot["slides"]
            i = s["index"]
            data = dict(
                id=self.game.id,
                phase="opening",
                version=self.game.version,
                server_time=self.at,
                index=i,
                image=slides[i]["image"],
            )
            if host:
                data.update(count=len(slides), note=slides[i]["note"])
            if display == "board" and i + 1 < len(slides):
                data["preload"] = slides[i + 1]["image"]
            return data
        video = host or (display == "board" and self.rights.host)
        clip = self.round_video()
        if clip and not (video or (display == "player" and clip.get("send_to_players") is True)):
            clip = None
        own = self.team_of(self.rights.player.id) if display == "player" else None
        phase = s["phase"]
        reveal = phase == "reveal"
        complete = phase in ("table", "finished")
        progress = self.comma_progress()
        partial = progress if progress and progress["next_at"] else None
        graded = complete or reveal or phase == "review"
        completed = s["round"] + int(complete)
        # Existing snapshots lack the optional per-round override. Always publish the final.
        checkpoint = s["round"] + 1 == len(self.rounds) or self.current.get(
            "show_totals", s["round"] + 1 in (4, 8)
        )
        board_scores = video and s.get("board_scores", False)
        totals = host or board_scores or (complete and checkpoint)
        round_scores = s.get("round_scores", self.current.get("show_round_scores", False))
        publish_round = complete and (host or round_scores)
        wager = phase in ("play", "extra") and any(
            q["kind"] == "wager" for q in self.visible_questions()
        )
        teams = []
        ids = [p for t in self.teams for p in t.members]
        names = dict(
            self.db.execute(select(Player.id, Player.alias).where(Player.id.in_(ids))).all()
        )
        for t in self.teams:
            sheet = self.sheet(t)
            row = dict(
                id=t.id,
                name=t.name,
                captain=t.captain,
                members=[dict(id=p, alias=names.get(p, "Игрок")) for p in t.members],
                filled=sum(any(a["value"]) for a in sheet.values()),
            )
            if totals:
                row["score"] = total(t, completed)
            if wager and t == own:
                row["wager_budget"] = max(0, total(t, s["round"]))
            if publish_round:
                row["round_score"] = sum(a["score"] for a in sheet.values())
            if t == own or (host and graded):
                entries = deepcopy(sheet)
                for i, entry in entries.items():
                    if not host and (
                        not self.revealed(int(i)) or (partial and int(i) == s["index"])
                    ):
                        entry.pop("score", None)
                row["sheet"] = entries
            teams.append(row)
        # Do not leak a hidden ranking through the order of the rows.
        if publish_round or totals:
            metric = "score" if totals else "round_score"
            teams.sort(key=lambda t: -t[metric])
            for i, t in enumerate(teams):
                previous = teams[i - 1]
                t["place"] = i + 1 if not i or previous[metric] != t[metric] else previous["place"]
        # Publish only the rates during the intro. Counts for the preview are host-only.
        rates = []
        if phase == "intro":
            for i, q in enumerate(self.questions):
                if q["kind"] != "commas":
                    continue
                rate = dict(
                    question=i,
                    points=q["points"],
                    penalty=q["penalty"],
                    missed_penalty=q.get("missed_penalty", 0),
                )
                if host:
                    rate.update(
                        correct=len(q["solution"]),
                        slots=len(q["comma_slots"]) if "comma_slots" in q else len(q["words"]) - 1,
                    )
                rates.append(rate)
        return dict(
            id=self.game.id,
            title=self.game.title,
            testing=self.game.testing,
            individual=self.game.snapshot["individual"],
            version=self.game.version,
            server_time=self.at,
            **({"round_video": clip} if clip else {}),
            **{
                k: v
                for k, v in s.items()
                if k not in ("round_scores", "comma_started")
                and (video or k not in ("video", "board_scores"))
            },
            **({"comma_progress": progress} if progress else {}),
            review_mode=self.current.get("review_mode", "optional"),
            show_totals=checkpoint,
            show_round_scores=round_scores,
            teams=teams,
            rounds=len(self.rounds),
            round_title=self.current["title"] if phase != "lobby" else "",
            rules=self.current["rules"] if phase != "lobby" else "",
            mode=self.current["mode"],
            auto=self.current["auto"],
            extra=self.current["extra"],
            seconds=self.current["seconds"],
            variable_seconds=any(
                q.get("seconds") and q["seconds"] != self.current["seconds"] for q in self.questions
            ),
            total=self.current["total"],
            count=len(self.questions),
            comma_scoring=rates,
            questions=[
                public_question(
                    q,
                    self.revealed(i, host=host),
                    presentation=video,
                    player=display == "player",
                    host=host and phase in ("review", "recap", "reveal"),
                    through=partial["through"] if partial and i == s["index"] else None,
                )
                for i, q in enumerate(self.visible_questions())
            ],
        )
