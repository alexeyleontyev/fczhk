from io import BytesIO

import pytest
from PIL import Image

from fczhk.avatars import MAX_BYTES
from tests.helpers import signed_data


def photo(fmt="PNG", color="red"):
    data = BytesIO()
    exif = Image.Exif()
    exif[270] = "private"
    Image.new("RGB", (410, 320), color).save(data, fmt, exif=exif)
    return data.getvalue()


def test_signed_photo_custom_override_and_reset(env, call):
    cfg, _, client, tokens, ids = env
    owner = {"Authorization": f"Bearer {tokens['player']}"}
    viewer = {"Authorization": f"Bearer {tokens['admin']}"}
    path = f"/api/players/{ids['player']}/avatar"

    def login(value):
        result = client.post(
            "/api/auth/telegram", json={"init_data": signed_data(cfg.bot_token, photo_url=value)}
        )
        assert result.status_code == 200
        return result.json()["player"]

    def listed():
        return next(x for x in call("GET", "/players") if x["id"] == ids["player"])

    first = "https://t.me/i/userpic/320/one.jpg"
    latest = "https://cdn1.telegram-cdn.org/file/two.jpg"
    assert login(first)["telegram_photo_url"] == listed()["telegram_photo_url"] == first
    upload = client.put("/api/me/avatar", content=photo(), headers=owner)
    assert upload.status_code == 200, upload.text
    version = upload.json()["avatar_hash"]
    assert call("GET", "/me", role="player")["avatar_hash"] == version
    assert "avatar_hash" not in call("GET", "/me")
    assert login(latest)["avatar_hash"] == version
    assert "telegram_photo_url" not in listed()
    assert listed()["avatar_hash"] == version
    assert client.get(path).status_code == 401
    result = client.get(path, headers=viewer, params={"v": version})
    assert result.headers["content-type"] == "image/jpeg"
    assert "no-store" in result.headers["cache-control"]
    assert b"private" not in result.content
    assert Image.open(BytesIO(result.content)).size == (256, 256)
    new = client.put("/api/me/avatar", content=photo("JPEG", "green"), headers=owner)
    assert new.json()["avatar_hash"] != version
    assert client.get(path, headers=viewer, params={"v": version}).status_code == 404
    assert call("DELETE", "/me/avatar", role="player") == {"telegram_photo_url": latest}
    assert listed()["telegram_photo_url"] == latest
    assert client.get(path, headers=viewer).status_code == 404
    assert "telegram_photo_url" not in login(None)
    assert "telegram_photo_url" not in listed()
    assert call("DELETE", "/me/avatar", role="player") == {}


@pytest.mark.parametrize(
    "content",
    [b"", b"bad", photo("GIF"), photo()[:60], b"x" * (MAX_BYTES + 1)],
    ids=["empty", "corrupt", "gif", "truncated", "large"],
)
def test_invalid_photo_is_rejected_without_overwriting(env, call, content):
    _, _, client, tokens, _ = env
    headers = {"Authorization": f"Bearer {tokens['player']}", "Content-Type": "image/png"}
    assert client.put("/api/me/avatar", content=content).status_code == 401
    version = client.put("/api/me/avatar", content=photo(), headers=headers).json()["avatar_hash"]
    response = client.put("/api/me/avatar", content=content, headers=headers)
    assert response.status_code == (413 if len(content) > MAX_BYTES else 400)
    assert call("GET", "/me", role="player")["avatar_hash"] == version
