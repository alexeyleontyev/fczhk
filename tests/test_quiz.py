from datetime import timedelta

from fczhk import db
from fczhk.auth import create_session
from fczhk.models import Player
from fczhk.quiz.questions import Definition, grade, prepare
from fczhk.routes import quiz


def permissions(call, mode="testing", testers=None, hosts=None):
    current = call("GET", "/quiz/access")
    return call(
        "PUT",
        "/quiz/access",
        dict(version=current["version"], mode=mode, testers=testers or [], hosts=hosts or []),
    )


def start(call, definition, role="admin", testing=False):
    template = call("POST", "/quiz/templates", definition, role, 201)
    game = call(
        "POST",
        "/quiz/games",
        dict(template_id=template["id"], version=1, testing=testing),
        role,
        201,
    )
    return "/quiz/games/" + str(game["id"])


def control(call, url, action="next", **kwargs):
    version = call("GET", url)["version"]
    call("POST", url + "/control", dict(action=action, version=version, **kwargs))
    return call("GET", url)


def test_hidden_quiz_covers_every_route_and_rejects_stale_roles(env, call, tmp_path):
    cfg, factory, client, tokens, ids = env
    with factory() as conn, conn.begin():
        admin = Player(alias="Сотрудник", telegram_id=103, admin_access=True)
        conn.add(admin)
        conn.flush()
        tokens["staff"] = create_session(conn, cfg, admin)
        ids["staff"] = admin.id
        # A username, even one previously associated with the owner, is not an identity.
        conn.get(Player, ids["player"]).telegram_username = "former_owner"
    client.app.state.frontend = tmp_path
    (tmp_path / "private").mkdir()
    (tmp_path / "private/quiz.js").write_text("export default 1")
    assert call("GET", "/me")["section"]["id"] == "quiz"
    assert call("GET", "/quiz/access")["mode"] == "hidden"
    assert "quiz" not in client.get("/api/openapi.json").text
    both = [ids["staff"], ids["player"]]
    permissions(call, "hidden", testers=both, hosts=both)
    assert call("GET", "/me", role="staff")["is_admin"]
    for role in ("player", "staff"):
        profile = call("GET", "/me", role=role)
        assert "quiz" not in profile and "section" not in profile
        assert "quiz" not in str(call("GET", "/players", role=role))
    assert "quiz" not in str(call("GET", "/operations", role="staff"))
    missing = client.get("/api/no-such-section").json()
    for route in quiz.router(client.app.state.context).routes:
        path = route.path.format(game_id=1, media_id="test", template_id=1)
        for role in ("player", "staff", None):
            headers = {"Authorization": "Bearer " + tokens[role]} if role else {}
            for method in route.methods:
                r = client.request(method, path, headers=headers, json={})
                assert r.status_code == 404 and r.json() == missing, (role, method, path)
                assert r.headers["cache-control"] == "no-store"
        for method in ("HEAD", "OPTIONS"):
            actual = client.request(method, path)
            unknown = client.request(method, "/api/no-such-section")
            assert actual.status_code == unknown.status_code
            assert actual.headers.get("allow") == unknown.headers.get("allow")
    headers = {"Authorization": "Bearer " + tokens["staff"], "Content-Type": "application/json"}
    assert client.put("/api/quiz/access", content=b"{", headers=headers).status_code == 404
    permissions(call, "testing", testers=[ids["staff"]], hosts=both)
    assert "quiz" not in call("GET", "/me", role="player")
    assert call("GET", "/me", role="staff")["quiz"]["host"]
    call("PUT", "/quiz/access", {}, role="staff", expected=403)
    bundle = client.get("/api/quiz/ui.js", headers=headers)
    assert bundle.status_code == 200 and bundle.headers["cache-control"] == "no-store"
    permissions(call, "hidden", testers=both, hosts=both)
    assert client.get("/api/quiz/ui.js", headers=headers).status_code == 404
    assert "quiz" not in call("GET", "/me", role="staff")
    cfg.admin_ids = "103"
    cfg.owner_id = 0
    assert call("GET", "/me", role="staff")["is_owner"]
    assert "section" not in call("GET", "/me", role="staff")
    call("GET", "/quiz/access", role="staff", expected=404)


def test_quiz_is_invisible_to_football_administrators_and_revocable(env, call):
    env[0].admin_ids = "102"
    player = env[4]["player"]
    me = call("GET", "/me", role="player")
    assert me["is_admin"] and "quiz" not in me
    assert call("GET", "/quiz/access")["mode"] == "hidden"
    for path in ("games", "templates", "example", "access", "media/xyz"):
        call("GET", "/quiz/" + path, role="player", expected=404)
    permissions(call, hosts=[player])
    call("GET", "/quiz/templates", role="player", expected=404)
    permissions(call, testers=[player])
    call("GET", "/quiz/templates", role="player", expected=403)
    permissions(call, testers=[player], hosts=[player])
    env[0].admin_ids = ""
    assert not call("GET", "/me", role="player")["is_admin"]
    call("GET", "/quiz/access", role="player", expected=403)
    call("GET", "/template", role="player", expected=403)
    url = start(call, call("GET", "/quiz/example"), "player")
    assert call("GET", url, role="player")["testing"]
    permissions(call, "public")
    assert call("GET", "/quiz/games", role="player") == []
    call("GET", url + "?display=board", role="player", expected=404)
    call("GET", "/quiz/templates", role="player", expected=403)
    permissions(call, "hidden")
    call("GET", "/quiz/games", role="player", expected=404)


def test_team_blanks_review_and_immutable_game(env, call):
    cfg, factory, _, tokens, ids = env
    with factory() as conn, conn.begin():
        other = Player(alias="Участник", telegram_id=103)
        conn.add(other)
        conn.flush()
        tokens["other"] = create_session(conn, cfg, other)
    permissions(call, "public")
    quiz = dict(
        title="Игра",
        rounds=[
            dict(
                title="Раунд",
                mode="manual",
                extra=0,
                questions=[
                    dict(prompt="Первый", solution=["Ёлка"], explanation="Секрет"),
                    dict(prompt="Второй", kind="commas", solution=["Я знал, что мы победим."]),
                ],
            )
        ],
    )
    url = start(call, quiz)
    call("POST", "/quiz/games", dict(template_id=1, version=1), expected=409)
    quiz["rounds"][0]["questions"][0]["solution"] = ["Сосна"]
    call("PUT", "/quiz/templates/1", dict(definition=quiz, version=1))
    call("PUT", "/quiz/templates/1", dict(definition=quiz, version=1), expected=409)
    call("POST", url + "/teams", dict(action="create", name="Первая"), "player")
    call("POST", url + "/teams", dict(action="join", team_id=1), "other")
    call("POST", url + "/teams", dict(action="create", name="Вторая"))
    assert not call("GET", url)["questions"]
    call("POST", url + "/control", dict(action="next", version=3), "player", 403)
    control(call, url)
    data = control(call, url)
    assert len(data["questions"]) == 1
    assert "Секрет" not in str(data) and "Ёлка" not in str(data)
    call("GET", url + "?display=host", role="player", expected=403)
    call("POST", url + "/teams", dict(action="leave"), "other", 409)
    body = dict(round=0, question=0, value=["нет"], revision=0)
    call("PUT", url + "/answer", body, "other", 403)
    call("PUT", url + "/answer", {**body, "question": 1}, "player", 409)
    call("PUT", url + "/answer", body, "player")
    call("PUT", url + "/answer", body, "player")
    assert call("GET", url, role="other")["teams"][0]["sheet"]["0"]["value"] == ["нет"]
    assert "sheet" not in call("GET", url)["teams"][0]
    assert all("sheet" not in t for t in call("GET", url + "?display=board")["teams"])
    call("POST", url + "/teams", dict(action="captain", team_id=1, player_id=ids["player"]))
    control(call, url)
    call("PUT", url + "/answer", {**body, "value": ["елка"]}, "player", 409)
    call("PUT", url + "/answer", {**body, "value": ["ЕЛКА!"], "revision": 1}, "player")
    call("PUT", url + "/answer", {**body, "question": 1, "value": ["1", "3", "4"]}, "player")
    review = control(call, url)
    assert review["phase"] == "review"
    call("PUT", url + "/answer", body, "player", 409)
    assert all("solution" not in q for q in review["questions"])
    assert "score" not in call("GET", url, role="player")["teams"][0]["sheet"]["0"]
    host = call("GET", url + "?display=host")
    assert host["teams"][0]["sheet"]["0"]["score"] == 1
    assert host["teams"][0]["sheet"]["1"]["score"] == -3
    mark = dict(question=0, team_ids=[1], score=2, version=review["version"])
    call("POST", url + "/score", mark)
    call("POST", url + "/score", mark, expected=409)
    revealed = control(call, url)
    assert revealed["questions"][0]["solution"] == ["Ёлка"]
    assert "solution" not in revealed["questions"][1]
    control(call, url)
    assert control(call, url)["teams"][1]["score"] == -1
    assert control(call, url)["phase"] == "finished"
    assert not call("GET", "/quiz/games")[0]["active"]
    call("POST", url + "/control", dict(action="cancel", version=1), expected=409)


def test_timers_server_cutoff_and_restart(call, monkeypatch):
    stamp = db.now()
    monkeypatch.setattr(db, "now", lambda: stamp)
    quiz = dict(
        title="Таймер",
        rounds=[
            dict(
                title="Авто",
                mode="combined",
                seconds=5,
                total=12,
                extra=3,
                auto=True,
                questions=[dict(prompt="Вопрос", solution=["Да"])] * 3,
            )
        ],
    )
    url = start(call, quiz)
    call("POST", url + "/teams", dict(action="create", name="Участник"))
    control(call, url)
    control(call, url)
    stamp += timedelta(seconds=2)
    control(call, url, "pause")
    stamp += timedelta(seconds=60)
    data = control(call, url, "add", seconds=2, timer="limit")
    assert data["index"] == 0
    body = dict(round=0, question=0, value=["Да"], revision=0)
    call("PUT", url + "/answer", body, expected=409)
    control(call, url, "resume")
    stamp += timedelta(seconds=4)
    assert call("GET", url)["index"] == 1
    stamp += timedelta(seconds=8)
    assert call("GET", url)["phase"] == "extra"
    call("PUT", url + "/answer", body)
    stamp += timedelta(seconds=3)
    call("PUT", url + "/answer", {**body, "value": ["Нет"], "revision": 1}, expected=409)
    assert call("GET", url + "?display=host")["teams"][0]["sheet"]["0"]["score"] == 1


def test_all_example_questions_and_validation(call):
    example = call("GET", "/quiz/example")
    questions = [
        q
        for r in prepare(Definition.model_validate(example).model_dump())["rounds"]
        for q in r["questions"]
    ]
    assert len(questions) == 10
    for q in questions:
        value = q["solution"][:1] if q["kind"] in ("text", "wager") else q["solution"]
        assert grade(q, {"value": value, "stake": 2}, 0) > 0
    assert grade(questions[6], {"value": ["Защищает ворота", "", ""]}) == 1
    example["rounds"][0]["questions"][1]["solution"] = ["Нет"]
    call("POST", "/quiz/templates", example, expected=422)


def test_quiz_upload_and_hidden_media(env, call):
    _, _, client, tokens, ids = env
    permissions(call, testers=[ids["player"]])

    def headers(role):
        return {"Authorization": f"Bearer {tokens[role]}", "Content-Type": "image/png"}

    from tests.test_avatars import photo

    blob = photo()
    assert (
        client.post("/api/quiz/media", content=blob, headers=headers("player")).status_code == 403
    )
    upload = client.post("/api/quiz/media", content=blob, headers=headers("admin"))
    assert upload.status_code == 201
    file = upload.json()
    path = "/api/quiz/media/" + file["id"]
    quiz = dict(
        title="Картинки",
        rounds=[
            dict(
                title="Раунд",
                questions=[
                    dict(prompt="Текст", solution=["x"]),
                    dict(prompt="Фото", solution=["y"], media=[file]),
                ],
            )
        ],
    )
    url = start(call, call("POST", "/quiz/validate", quiz))
    game_path = path + "?game_id=" + url.rsplit("/", 1)[1]
    call("POST", url + "/teams", dict(action="create", name="A"))
    control(call, url)
    control(call, url)
    assert client.get(path, headers=headers("player")).status_code == 403
    assert client.get(game_path, headers=headers("player")).status_code == 404
    control(call, url)
    assert client.get(game_path, headers=headers("player")).content == blob
    permissions(call, mode="public")
    assert client.get(game_path, headers=headers("player")).status_code == 404
    assert client.get(path, headers=headers("admin")).content == blob


def test_video_only_for_host_and_trusted_board_with_range_and_revocation(env, call):
    cfg, factory, client, tokens, ids = env
    with factory() as conn, conn.begin():
        host = Player(alias="Пульт", telegram_id=190)
        conn.add(host)
        conn.flush()
        tokens["host"] = create_session(conn, cfg, host)
    testers = [host.id, ids["player"]]
    permissions(call, testers=testers, hosts=[host.id])
    auth = {"Authorization": "Bearer " + tokens["host"]}
    member = {"Authorization": "Bearer " + tokens["player"]}
    content = b"\x1a\x45\xdf\xa3" + bytes(range(256)) * 1024
    headers = {**auth, "Content-Type": "video/webm"}
    result = client.post("/api/quiz/media", content=content, headers=headers)
    assert result.status_code == 201
    media = result.json()
    mid = media["id"]
    assert (cfg.quiz_media_dir / mid).read_bytes() == content
    path = "/api/quiz/media/" + mid
    quiz_data = dict(
        title="Тест видео",
        rounds=[
            dict(
                title="Раунд",
                mode="manual",
                questions=[
                    dict(prompt="Первый", solution=["A"], media=[media]),
                    dict(prompt="Второй", solution=["Б"]),
                ],
            )
        ],
    )
    url = start(call, quiz_data)
    game_id = url.split("/")[-1]
    suffix = "?game_id=" + game_id
    assert client.post(path + "/playback" + suffix, headers=auth).status_code == 404
    call("POST", url + "/teams", dict(action="create", name="A"), "player")
    control(call, url)
    control(call, url)
    for role, view in (("admin", "host"), ("host", "board"), ("host", "host")):
        assert call("GET", url + "?display=" + view, role=role)["questions"][0]["media"] == [media]
    cmd = dict(media_id=mid, playing=True, position=1.5, version=call("GET", url)["version"])
    call("POST", url + "/video", cmd, "player", 403)
    call("POST", url + "/video", cmd, "host")
    board = call("GET", url + "?display=board", role="host")
    assert board["video"]["position"] == 1.5 and board["video"]["playing"]
    assert board["video"]["at"] > board["server_time"]
    for role, view in (("admin", "player"), ("player", "board"), ("player", "player")):
        data = call("GET", url + "?display=" + view, role=role)
        assert (
            mid not in str(data)
            and "video" not in data
            and data["questions"][0]["prompt"] == "Первый"
        )
    assert client.get(path + suffix, headers=member).status_code == 404
    assert client.post(path + "/playback" + suffix, headers=member).status_code == 403
    grant = client.post(path + "/playback" + suffix, headers=auth)
    assert grant.status_code == 200 and "HttpOnly" in grant.headers["set-cookie"]
    stream = path + suffix + "&play=" + grant.json()["handle"]
    assert tokens["host"] not in stream
    response = client.get(stream, headers={"Range": "bytes=3-60"})
    assert response.status_code == 206 and response.content == content[3:61]
    assert response.headers["content-range"] == f"bytes 3-60/{len(content)}"
    assert response.headers["cache-control"] == "no-store"
    assert client.get(stream, headers={"Range": "bytes=-10"}).content == content[-10:]
    assert client.get(stream, headers={"Range": "bytes=999999-"}).status_code == 416
    assert client.get(stream, headers=member).status_code == 404
    assert client.get(stream + "x").status_code == 404
    assert client.get(stream.replace(suffix + "&", "?")).status_code == 404
    cmd.update(version=board["version"], playing=False, position=5)
    call("POST", url + "/video", cmd, "host")
    assert not call("GET", url + "?display=board", role="host")["video"]["playing"]
    control(call, url)
    assert "video" not in call("GET", url + "?display=board", role="host")
    cmd.update(version=call("GET", url)["version"])
    call("POST", url + "/video", cmd, "host", 404)
    permissions(call, testers=testers)
    assert client.get(stream).status_code == 404
    permissions(call, testers=testers, hosts=[host.id])
    assert client.get(stream).status_code == 200
    call("POST", "/auth/logout", role="host")
    assert client.get(stream).status_code == 404


def test_video_opt_in_is_per_question_per_clip_and_bound_to_game(env, call):
    _, _, client, tokens, ids = env
    permissions(call, testers=[ids["player"]])
    auth = {"Authorization": "Bearer " + tokens["admin"], "Content-Type": "video/mp4"}
    player = {"Authorization": "Bearer " + tokens["player"]}
    content = b"\x00\x00\x00\x18ftypisom" + bytes(range(128))
    first, second = [
        client.post("/api/quiz/media", content=content, headers=auth).json() for _ in range(2)
    ]
    shared = {**first, "send_to_players": True}
    hidden = {**second, "send_to_players": False}
    definition = dict(
        title="Повторное использование видео",
        rounds=[
            dict(
                title="Клипы",
                mode="manual",
                extra=0,
                questions=[
                    dict(prompt="Только ТВ", solution=["A"], media=[first]),
                    dict(prompt="Один из двух", solution=["Б"], media=[shared, hidden]),
                ],
            ),
            dict(
                title="Ещё раз",
                mode="manual",
                questions=[
                    dict(prompt="Снова только ТВ", solution=["В"], media=[first]),
                ],
            ),
        ],
    )
    saved = call("POST", "/quiz/validate", definition)
    questions = saved["rounds"][0]["questions"]
    assert questions[0]["media"] == [first]
    assert questions[1]["media"] == [shared, second]
    url = start(call, saved)
    assert call("GET", "/quiz/templates/1")["definition"] == saved
    # Later template edits cannot change the permissions in a running game.
    questions[0]["media"][0]["send_to_players"] = True
    questions[1]["media"][0]["send_to_players"] = False
    call("PUT", "/quiz/templates/1", {"version": 1, "definition": saved})
    path = "/api/quiz/media/" + first["id"]
    other = "/api/quiz/media/" + second["id"]
    suffix = "?game_id=" + url.rsplit("/", 1)[1]
    call("POST", url + "/teams", dict(action="create", name="А"), "player")
    control(call, url)
    control(call, url)
    assert first["id"] not in str(call("GET", url, role="player"))
    assert client.get(path + suffix, headers=player).status_code == 404
    assert client.post(path + "/playback" + suffix, headers=player).status_code == 403
    control(call, url)
    data = call("GET", url, role="player")
    assert [q["media"] for q in data["questions"]] == [[], [shared]]
    assert second["id"] not in str(data)
    assert first["id"] not in str(call("GET", url + "?display=board", role="player"))
    assert client.get(other + suffix, headers=player).status_code == 404
    assert client.post(other + "/playback" + suffix, headers=player).status_code == 403
    assert client.post(path + "/playback", headers=player).status_code == 403
    cmd = dict(media_id=first["id"], playing=True, position=0, version=data["version"])
    call("POST", url + "/video", cmd, "player", 403)
    call("POST", url + "/video", cmd)
    assert "video" not in call("GET", url, role="player")
    grant = client.post(path + "/playback" + suffix, headers=player)
    assert grant.status_code == 200
    stream = path + suffix + "&play=" + grant.json()["handle"]
    response = client.get(stream, headers={"Range": "bytes=4-11"})
    assert response.status_code == 206 and response.content == content[4:12]
    permissions(call, "hidden")
    assert client.get(stream).status_code == 404
    permissions(call, testers=[ids["player"]])
    assert client.get(stream).content == content
    for phase in ("review", "reveal", "reveal", "table", "intro", "play"):
        assert control(call, url)["phase"] == phase
    assert first["id"] not in str(call("GET", url, role="player"))
    assert client.get(stream).status_code == 404
    assert client.get(path + suffix, headers=player).status_code == 404


def test_attachment_upload_limits_cleanup_and_mime_consistency(env, call, monkeypatch):
    cfg, _, client, tokens, _ = env
    headers = {"Authorization": "Bearer " + tokens["admin"], "Content-Type": "video/mp4"}
    monkeypatch.setattr(quiz.attachments, "VIDEO_MIB", 1)
    assert client.post("/api/quiz/media", content=b"", headers=headers).status_code == 400
    assert (
        client.post("/api/quiz/media", content=b"not a movie", headers=headers).status_code == 400
    )
    assert (
        client.post("/api/quiz/media", content=b"x" * 1048577, headers=headers).status_code == 413
    )
    assert list(cfg.quiz_media_dir.iterdir()) == []
    video = client.post("/api/quiz/media", content=b"\0\0\0\x18ftypisom", headers=headers).json()
    example = call("GET", "/quiz/example")
    for value in ("true", "false", 1, None):
        example["rounds"][0]["questions"][0]["media"] = [{**video, "send_to_players": value}]
        call("POST", "/quiz/validate", example, expected=422)
    example["rounds"][0]["questions"][0]["media"] = [
        {**video, "mime": "image/png", "send_to_players": True}
    ]
    call("POST", "/quiz/validate", example, expected=422)
    example["rounds"][0]["questions"][0]["media"] = [{**video, "mime": "image/png"}, video]
    call("POST", "/quiz/validate", example, expected=400)


def test_individual_nearest_tie_and_wager_limit(call):
    permissions(call, mode="public")
    quiz = dict(
        title="Блиц",
        individual=True,
        rounds=[
            dict(
                title="Раунд",
                mode="round",
                extra=0,
                questions=[
                    dict(kind="nearest", prompt="Число", solution=["5"], points=3),
                ],
            ),
            dict(
                title="Финал",
                mode="round",
                extra=0,
                questions=[
                    dict(kind="wager", prompt="Кто?", solution=["я"]),
                    dict(kind="wager", prompt="Где?", solution=["там"]),
                ],
            ),
        ],
    )
    url = start(call, quiz)
    for role in ["admin", "player"]:
        call("POST", url + "/teams", dict(action="create"), role)
    call("POST", url + "/teams", dict(action="join", team_id=1), "player", 409)
    control(call, url)
    control(call, url)
    a = dict(round=0, question=0, revision=0, value=["4,5"])
    call("PUT", url + "/answer", a)
    call("PUT", url + "/submission", dict(round=0, submitted=True))
    call("PUT", url + "/answer", {**a, "revision": 1}, expected=409)
    call("PUT", url + "/answer", {**a, "value": ["5.5"]}, "player")
    control(call, url)
    control(call, url)
    table = control(call, url)
    assert [(t["score"], t["place"]) for t in table["teams"]] == [(3, 1), (3, 1)]
    control(call, url)
    control(call, url)
    bet = dict(round=1, question=0, revision=0, value=["нет"], stake=2)
    call("PUT", url + "/answer", bet)
    call("PUT", url + "/answer", {**bet, "question": 1}, expected=400)
    call("PUT", url + "/answer", {**bet, "question": 1, "stake": 1, "value": ["там"]})
    control(call, url, "close")
    scores = call("GET", url + "?display=host")["teams"][0]["sheet"]
    assert scores["0"]["score"] == -2 and scores["1"]["score"] == 1


def test_quiz_presenter_clock_and_early_submission(call, monkeypatch):
    stamp = db.now()
    monkeypatch.setattr(db, "now", lambda: stamp)
    url = start(
        call,
        dict(
            title="Квиз",
            rounds=[
                dict(
                    title="Тест",
                    mode="round",
                    intro_seconds=15,
                    reveal_seconds=20,
                    break_seconds=30,
                    questions=[
                        dict(prompt="Один", solution=["Первый"]),
                        dict(prompt="Два", solution=["Второй"]),
                    ],
                )
            ],
        ),
    )
    call("POST", url + "/teams", dict(action="create", name="Тест"))
    intro = control(call, url)
    assert intro["deadline"] == stamp.timestamp() + 15
    stamp += timedelta(seconds=30)
    assert call("GET", url)["phase"] == "intro"
    control(call, url)
    control(call, url, "present", question=1)
    assert call("GET", url + "?display=board")["presented"] == 1
    call("PUT", url + "/submission", dict(round=0, submitted=True))
    a = dict(round=0, question=0, value=["Первый"], revision=0)
    call("PUT", url + "/answer", a, expected=409)
    call("PUT", url + "/submission", dict(round=0, submitted=False))
    call("PUT", url + "/answer", a)
    control(call, url, "close")
    assert control(call, url)["deadline"] == stamp.timestamp() + 20
    control(call, url)
    assert control(call, url)["deadline"] == stamp.timestamp() + 30
