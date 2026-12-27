"""Private quiz endpoints. Football admin status never grants access here."""

import asyncio
import secrets
from copy import deepcopy
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse
from fastapi.routing import APIRoute
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.routing import Match

from ..models import Player, QuizAccess, QuizGame, QuizMedia, QuizTemplate
from ..quiz import media as attachments
from ..quiz.access import (
    Access,
    SettingsEdit,
    access,
    change_access,
    locked_opening_access,
    open_before_game,
    settings_data,
)
from ..quiz.game import (
    Answer,
    CommaScoring,
    Control,
    Mark,
    Run,
    Submission,
    TeamEdit,
    VideoCommand,
    initial,
)
from ..quiz.pictures import Size
from ..quiz.questions import Definition, prepare, visible_media
from ..schemas import Version
from ..services import DomainError, audit


class EditTemplate(Version):
    definition: Definition


class FromTemplate(Version):
    template_id: int = Field(gt=0)


class OpenGame(FromTemplate):
    testing: bool = True


def validate_media(db, definition):
    refs = {(m.id, m.mime) for r in definition.rounds for q in r.questions for m in q.media}
    refs.update((slide.image.id, slide.image.mime) for slide in definition.slides)
    refs.update(
        (m.id, m.mime) for r in definition.rounds for m in (r.intro_video, r.outro_video) if m
    )
    ids = {media_id for media_id, _ in refs}
    if (
        refs
        and set(db.execute(select(QuizMedia.id, QuizMedia.mime).where(QuizMedia.id.in_(ids))))
        != refs
    ):
        raise DomainError("Один из файлов отсутствует. Загрузите его заново.")


class PrivateRoute(APIRoute):
    """Keep unknown sessions and early JSON errors indistinguishable from missing routes."""

    def matches(self, scope):
        match, child = super().matches(scope)
        # Let the normal API fallback supply Allow for unsupported methods.
        return (Match.NONE, {}) if match is Match.PARTIAL else (match, child)

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except (DomainError, RequestValidationError):
                # FastAPI can reject malformed JSON before it runs any dependencies.
                if not getattr(request.state, "can_view_quiz", False):
                    raise DomainError("Не найдено", 404) from None
                raise

        return handle


def router(ctx):
    database = Depends(ctx.db_dep, scope="function")
    playback = attachments.Playback()

    async def identify(request: Request):
        auth = request.headers.get("authorization", "")
        if not auth and request.scope["endpoint"] is file:
            return await ctx.current_by_digest(playback.digest(request))
        return await ctx.current(auth)

    def viewer(request: Request, p: Player = Depends(identify)):
        with ctx.factory() as db:
            rights = access(db, ctx.cfg, p)
        rights.require()
        request.state.can_view_quiz = True
        return rights

    def host(rights: Access = Depends(viewer)):
        rights.require_host()
        return rights

    def manager(rights: Access = Depends(viewer)):
        rights.require_manager()
        return rights

    # One active game and one API process. The signal contains no game data.
    # A missed notification or server restart only costs a bounded refresh.
    pulse = asyncio.Event()
    cursor = secrets.token_hex(12)

    async def publish(request: Request):
        nonlocal pulse, cursor
        yield
        # The function-scoped transaction below has committed. Don't fan out
        # each captain's individual keystrokes to the entire audience.
        if request.scope["endpoint"] is not save:
            pulse.set()
            pulse = asyncio.Event()
            cursor = secrets.token_hex(12)

    def game(
        game_id: int,
        rights: Access = Depends(viewer),
        _=Depends(publish, scope="function"),
        db: Session = database,
    ):
        return Run(db, rights, game_id)

    async def watch(
        request: Request,
        game_id: int,
        rights: Access = Depends(viewer),
        since: str = "",
        wait_ms: int = Query(default=0, ge=0, le=5000),
    ):
        # No worker thread, open DB session or game lock during the wait.
        if wait_ms and since == f"{game_id}.{cursor}":
            try:
                await asyncio.wait_for(pulse.wait(), timeout=wait_ms / 1000)
            except TimeoutError:
                pass
            # Access, session and role might all have changed while waiting.
            rights = await run_in_threadpool(viewer, request, await identify(request))
        return rights, f"{game_id}.{cursor}"

    app = APIRouter(
        prefix="/api/quiz",
        dependencies=[Depends(viewer)],
        include_in_schema=False,
        route_class=PrivateRoute,
    )

    @app.get("/ui.js")
    def interface(request: Request):
        bundle = request.app.state.frontend / "private" / "quiz.js"
        if not bundle.is_file():
            raise DomainError("Не найдено", 404)
        return FileResponse(bundle, media_type="text/javascript")

    @app.get("/access")
    def permissions(rights: Access = Depends(manager), db: Session = database):
        data = settings_data(rights.settings)
        if not rights.owner:
            data["owner_player_id"] = db.scalar(
                select(Player.id).where(Player.telegram_id == ctx.cfg.owner_id)
            )
        return data

    @app.put("/access", dependencies=[Depends(publish, scope="function")])
    def update_permissions(
        body: SettingsEdit, rights: Access = Depends(manager), db: Session = database
    ):
        return change_access(db, ctx.cfg, rights.player, body)

    @app.post("/access/open", dependencies=[Depends(publish, scope="function")])
    def open_access(body: Version, rights: Access = Depends(host), db: Session = database):
        return open_before_game(db, ctx.cfg, rights.player, body.version)

    @app.post("/validate", dependencies=[Depends(host)])
    def validate(body: Definition, db: Session = database):
        validate_media(db, body)
        return body

    @app.get("/example", dependencies=[Depends(host)])
    def example():
        return Definition.model_validate_json(
            (Path(__file__).parents[1] / "quiz" / "example.json").read_text()
        )

    @app.get("/templates", dependencies=[Depends(host)])
    def templates(db: Session = database):
        return [
            dict(
                id=t.id,
                version=t.version,
                title=t.definition["title"],
                slides=len(t.definition.get("slides", [])),
                rounds=len(t.definition["rounds"]),
                questions=sum(len(r["questions"]) for r in t.definition["rounds"]),
            )
            for t in db.scalars(select(QuizTemplate).order_by(QuizTemplate.id.desc()))
        ]

    @app.get("/templates/{template_id}", dependencies=[Depends(host)])
    def template(template_id: int, db: Session = database):
        t = db.get(QuizTemplate, template_id)
        if not t:
            raise DomainError("Шаблон не найден", 404)
        # Editing or copying a saved template must preserve its original scoring.
        definition = deepcopy(t.definition)
        for r in definition["rounds"]:
            for q in r["questions"]:
                if q["kind"] == "commas":
                    q.setdefault("missed_penalty", 0)
        return dict(id=t.id, version=t.version, definition=definition)

    @app.post("/templates", status_code=201)
    def create_template(body: Definition, rights: Access = Depends(host), db: Session = database):
        validate_media(db, body)
        t = QuizTemplate(definition=body.model_dump())
        db.add(t)
        db.flush()
        audit(db, rights.player.id, "quiz.create", template=t.id)
        return dict(id=t.id, version=t.version)

    @app.put("/templates/{template_id}")
    def edit_template(
        template_id: int, body: EditTemplate, rights: Access = Depends(host), db: Session = database
    ):
        t = db.get(QuizTemplate, template_id, with_for_update=True)
        if not t or t.version != body.version:
            raise DomainError("Шаблон уже изменён. Сохраните свою копию.", 409)
        validate_media(db, body.definition)
        t.version += 1
        t.definition = body.definition.model_dump()
        audit(db, rights.player.id, "quiz.edit", template=t.id, version=t.version)
        return dict(id=t.id, version=t.version)

    @app.post("/media", dependencies=[Depends(host)], status_code=201)
    async def upload(request: Request):
        return await attachments.upload(ctx, request)

    def attachment(
        request: Request,
        media_id: str,
        game_id: int | None = None,
        rights: Access = Depends(viewer),
    ):
        # Release the game lock before decoding an image or streaming bytes.
        with ctx.factory() as db, db.begin():
            if game_id is None:
                rights.require_host()
            else:
                run = Run(db, rights, game_id)
                clip = run.round_video()
                allowed_clip = (
                    clip
                    and clip["id"] == media_id
                    and (rights.host or clip.get("send_to_players") is True)
                )
                if not allowed_clip and not any(
                    m["id"] == media_id
                    for i, q in enumerate(run.visible_questions())
                    for m in visible_media(
                        q, presentation=rights.host, player=not rights.host, reveal=run.revealed(i)
                    )
                ):
                    if request.method == "POST" and not rights.host:
                        raise DomainError("Файл недоступен для игроков", 403)
                    raise DomainError("Не найдено", 404)
            item = db.get(QuizMedia, media_id)
            if not item:
                raise DomainError("Не найдено", 404)
            if not (ctx.cfg.quiz_media_dir / item.id).is_file():
                db.refresh(item, ["content"])
            return item

    @app.post("/media/{media_id}/playback")
    def playback_access(
        request: Request,
        response: Response,
        game_id: int | None = None,
        item: QuizMedia = Depends(attachment),
    ):
        if not item.mime.startswith(("video/", "audio/")):
            raise DomainError("Не найдено", 404)
        return playback.issue(
            response,
            ctx.digest(request.headers["authorization"]),
            item.id,
            game_id,
            secure=ctx.cfg.env == "production",
        )

    @app.get("/media/{media_id}")
    def file(item: QuizMedia = Depends(attachment), size: Size | None = None):
        return attachments.send_file(ctx.cfg.quiz_media_dir, item, size)

    @app.get("/games")
    def games(rights: Access = Depends(viewer), db: Session = database):
        query = select(
            QuizGame.id,
            QuizGame.title,
            QuizGame.testing,
            QuizGame.created_at,
            QuizGame.slot,
            QuizGame.state,
        )
        if not rights.tester:
            query = query.where(QuizGame.testing.is_(False))
        return [
            dict(
                id=g.id,
                title=g.title,
                testing=g.testing,
                created_at=g.created_at,
                active=g.slot is not None,
            )
            for g in db.execute(query.order_by(QuizGame.id.desc()))
            if g.state["phase"] != "cancelled" and (g.state["phase"] != "opening" or rights.manager)
        ]

    @app.post("/games", status_code=201)
    def open_game(body: OpenGame, rights: Access = Depends(host), db: Session = database):
        # A concurrent publication must not turn a closed rehearsal into a public game.
        current = db.get(QuizAccess, 1, with_for_update=True)
        if current and current.version != rights.settings.version:
            raise DomainError("Доступ изменился. Обновите страницу.", 409)
        testing = body.testing or rights.settings.mode != "public"
        rights.require(testing)
        return reserve(body, rights, db, testing=testing)

    @app.post("/openings", status_code=201)
    def opening(body: FromTemplate, rights: Access = Depends(host), db: Session = database):
        locked_opening_access(db, rights)
        return reserve(body, rights, db, testing=False, opening=True)

    def reserve(body, rights, db, *, testing, opening=False):
        template = db.get(QuizTemplate, body.template_id, with_for_update=True)
        if not template or template.version != body.version:
            raise DomainError("Шаблон изменился. Обновите список.", 409)
        if opening and not template.definition.get("slides"):
            raise DomainError("Добавьте слайды вступления в шаблон")
        if db.scalar(select(QuizGame.id).where(QuizGame.slot == 1)):
            raise DomainError("Сначала завершите текущую игру", 409)
        g = QuizGame(
            template_id=template.id,
            title=template.definition["title"],
            snapshot=prepare(template.definition),
            state=initial(opening=opening),
            slot=1,
            testing=testing,
        )
        db.add(g)
        db.flush()
        audit(
            db,
            rights.player.id,
            "quiz.opening" if opening else "quiz.open",
            game=g.id,
            testing=testing,
        )
        return {"id": g.id}

    @app.get("/games/{game_id}")
    def view(
        game_id: int,
        display: Literal["player", "host", "board"] = "player",
        observation=Depends(watch),
        db: Session = database,
    ):
        rights, signal = observation
        run = Run(db, rights, game_id)
        data = run.view(display)
        if run.game.slot:
            data["cursor"] = signal
        if display == "host" and data["phase"] == "lobby":
            candidates = run.db.scalars(
                select(Player).where(Player.merged_into.is_(None), Player.telegram_id.is_not(None))
            )
            data["eligible"] = [
                p.id
                for p in candidates
                if (a := access(run.db, ctx.cfg, p)).visible and (not run.game.testing or a.tester)
            ]
        if ctx.cfg.bot_username and data["phase"] != "opening":
            data["invite"] = f"https://t.me/{ctx.cfg.bot_username.lstrip('@')}?startapp=quiz"
        return data

    @app.post("/games/{game_id}/teams")
    def team(body: TeamEdit, run: Run = Depends(game)):
        run.team_edit(ctx.cfg, body)
        return {"ok": True}

    @app.put("/games/{game_id}/answer")
    def save(body: Answer, run: Run = Depends(game)):
        return run.answer(body)

    @app.put("/games/{game_id}/submission")
    def submit(body: Submission, run: Run = Depends(game)):
        run.submit(body)
        return {"ok": True}

    @app.post("/games/{game_id}/control", dependencies=[Depends(host)])
    def control(body: Control, run: Run = Depends(game)):
        run.control(body)
        return {"ok": True}

    @app.put("/games/{game_id}/comma-scoring", dependencies=[Depends(host)])
    def comma_scoring(body: CommaScoring, run: Run = Depends(game)):
        run.set_comma_scoring(body)
        return {"ok": True}

    @app.post("/games/{game_id}/video", dependencies=[Depends(host)])
    def video(body: VideoCommand, run: Run = Depends(game)):
        run.video(body)
        return {"ok": True}

    @app.post("/games/{game_id}/score", dependencies=[Depends(host)])
    def score(body: Mark, run: Run = Depends(game)):
        run.mark(body)
        return {"ok": True}

    return app
