"""Only verified Telegram logins update the fallback. Custom photos are private thumbnails."""

import hashlib
from io import BytesIO
from threading import BoundedSemaphore
from urllib.parse import urlsplit

from PIL import Image, ImageOps
from sqlalchemy import select

from .models import Player, PlayerAvatar
from .services import DomainError, audit

MAX_BYTES = 5_000_000
SIZE = 256
# Bound concurrent image decodes even for direct API clients sending full-size photos.
_decoders = BoundedSemaphore(2)


def telegram_photo(value):
    if not isinstance(value, str) or len(value) > 2048:
        return None
    try:
        parts = urlsplit(value)
        if parts.scheme != "https" or parts.username is not None or parts.port not in (443, None):
            return None
        host = parts.hostname or ""
        if any(
            host == d or host.endswith("." + d)
            for d in ("t.me", "telegram.org", "telegram-cdn.org", "telesco.pe")
        ):
            return value
    except ValueError:
        pass
    return None


def metadata(avatar, *, own=False):
    data = {}
    if avatar:
        if avatar.image_hash:
            data["avatar_hash"] = avatar.image_hash
        if avatar.telegram_url and (own or not avatar.image_hash):
            data["telegram_photo_url"] = avatar.telegram_url
    return data


def _locked(db, player_id):
    # Serialize first insert and independent changes of the two sources.
    db.scalar(select(Player.id).where(Player.id == player_id).with_for_update())
    return db.get(PlayerAvatar, player_id)


def sync_telegram(db, player_id, value):
    url = telegram_photo(value)
    avatar = _locked(db, player_id)
    if avatar or url:
        if not avatar:
            avatar = PlayerAvatar(player_id=player_id)
            db.add(avatar)
        avatar.telegram_url = url
    return avatar


def thumbnail(content):
    try:
        with _decoders, Image.open(BytesIO(content), formats=("JPEG", "PNG")) as source:
            if source.width * source.height > 16_000_000 or getattr(source, "is_animated", False):
                raise DomainError("Выберите JPG или PNG без анимации до 16 мегапикселей.")
            source.draft("RGB", (SIZE, SIZE))
            ImageOps.exif_transpose(source, in_place=True)
            image = ImageOps.fit(
                source.convert("RGBA"),
                (SIZE, SIZE),
                Image.Resampling.LANCZOS,
            )
            clean = Image.new("RGB", image.size, "white")
            clean.paste(image, mask=image.getchannel("A"))
            output = BytesIO()
            clean.save(output, "JPEG", quality=90)
            return output.getvalue()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise DomainError("Не удалось прочитать фото. Выберите исправный JPG или PNG.") from exc


def set_custom(factory, player_id, content):
    image = thumbnail(content) if content is not None else None
    with factory() as db, db.begin():
        avatar = _locked(db, player_id)
        if not avatar:
            if not image:
                return {}
            avatar = PlayerAvatar(player_id=player_id)
            db.add(avatar)
        avatar.content = image
        avatar.image_hash = hashlib.sha256(image).hexdigest() if image else None
        audit(db, player_id, "avatar.updated" if image else "avatar.removed")
        return metadata(avatar, own=True)
