"""Private disk attachments. No original names or client paths reach the filesystem."""

import secrets
import time
from pathlib import Path
from typing import get_args
from uuid import uuid4

import anyio
import jwt
from fastapi import Request, Response
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from ..models import QuizMedia
from ..services import DomainError
from .access import access
from .pictures import Size, rendition
from .questions import MediaType

VIDEO_MIB = 128
OTHER_MIB = 25
PLAYBACK_TTL = 3600


async def upload(ctx, request: Request):
    mime = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if mime in ("audio/x-m4a", "audio/m4a"):
        mime = "audio/mp4"
    if mime not in get_args(MediaType):
        raise DomainError("Выберите изображение, аудио или видео поддерживаемого формата")
    limit = VIDEO_MIB if mime.startswith("video/") else OTHER_MIB
    size = 0
    header = bytearray()
    media_id = str(uuid4())
    path = ctx.cfg.quiz_media_dir / media_id

    def publish(player):
        # A long upload must not keep a transaction open or outlive a permission change.
        with ctx.factory() as db, db.begin():
            rights = access(db, ctx.cfg, player)
            rights.require()
            rights.require_host()
            # Empty content distinguishes disk files from old inline attachments.
            db.add(QuizMedia(id=media_id, mime=mime, content=b""))

    created = published = False
    try:
        await anyio.Path(path.parent).mkdir(mode=0o700, parents=True, exist_ok=True)
        async with await anyio.open_file(path, "xb") as target:
            created = True
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit * 1024 * 1024:
                    raise DomainError(f"Файл больше {limit} МиБ", 413)
                if chunk:
                    if len(header) < 12:
                        header.extend(chunk[: 12 - len(header)])
                    await target.write(chunk)
        if not size:
            raise DomainError("Пустой файл")
        if (mime in ("video/mp4", "audio/mp4") and header[4:8] != b"ftyp") or (
            mime == "video/webm" and header[:4] != b"\x1a\x45\xdf\xa3"
        ):
            raise DomainError("Проверьте формат файла. Ожидается MP4, M4A или WebM.")
        player = await ctx.current(request.headers.get("authorization", ""))
        await run_in_threadpool(publish, player)
        published = True
        return {"id": media_id, "mime": mime}
    except OSError as exc:
        raise DomainError("Не удалось записать файл. Проверьте место на диске.", 507) from exc
    finally:
        if created and not published:
            with anyio.CancelScope(shield=True):
                await anyio.Path(path).unlink(missing_ok=True)


def send_file(root: Path, item: QuizMedia, size: Size | None = None):
    headers = {
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
    }
    path = root / item.id
    if path.is_file():
        if size and item.mime.startswith("image/"):
            resized = rendition(path, size)
            if resized is not None and resized.stat().st_size < path.stat().st_size:
                return FileResponse(resized, media_type="image/webp", headers=headers)
        return FileResponse(path, media_type=item.mime, headers=headers)
    if item.content:
        return Response(item.content, media_type=item.mime, headers=headers)
    raise DomainError("Файл не найден", 404)


class Playback:
    """Native playback cannot send Bearer headers. Bind a short-lived cookie to one file and game."""

    def __init__(self):
        self.key = secrets.token_bytes(32)

    def issue(
        self, response: Response, digest: str, media_id: str, game_id: int | None, secure: bool
    ):
        handle = secrets.token_urlsafe(12)
        payload = dict(
            sub=digest,
            media=media_id,
            game=game_id,
            handle=handle,
            exp=int(time.time()) + PLAYBACK_TTL,
        )
        response.set_cookie(
            "play_" + handle,
            jwt.encode(payload, self.key, algorithm="HS256"),
            path="/api/quiz/media/" + media_id,
            max_age=PLAYBACK_TTL,
            httponly=True,
            secure=secure,
            samesite="strict",
        )
        return {"handle": handle}

    def digest(self, request: Request) -> str:
        handle = request.query_params.get("play", "")
        try:
            data = jwt.decode(
                request.cookies.get("play_" + handle, ""), self.key, algorithms=["HS256"]
            )
        except jwt.InvalidTokenError:
            raise DomainError("Не найдено", 404) from None
        game = request.query_params.get("game_id")
        if (
            data["handle"] != handle
            or data["media"] != request.path_params["media_id"]
            or (str(data["game"]) if data["game"] is not None else None) != game
        ):
            raise DomainError("Не найдено", 404)
        return data["sub"]
