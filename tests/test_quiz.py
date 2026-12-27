from datetime import timedelta

from fczhk import db
from fczhk.auth import create_session
from fczhk.models import Player, QuizTemplate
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


def control(call, url, action="next", *, display="player", **kwargs):
    version = call("GET", url)["version"]
    call("POST", url + "/control", dict(action=action, version=version, **kwargs))
    return call("GET", url + "?display=" + display)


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
    assert host["teams"][0]["sheet"]["1"]["score"] == -4
    mark = dict(question=0, team_ids=[1], score=2, version=review["version"])
    call("POST", url + "/score", mark)
    call("POST", url + "/score", mark, expected=409)
    revealed = control(call, url)
    assert revealed["questions"][0]["solution"] == ["Ёлка"]
    assert "solution" not in revealed["questions"][1]
    control(call, url)
    assert control(call, url)["teams"][1]["score"] == -2
    assert control(call, url)["phase"] == "finished"
    assert not call("GET", "/quiz/games")[0]["active"]
    call("POST", url + "/control", dict(action="cancel", version=1), expected=409)


def test_fixed_prediction_buttons_preserve_order_and_grading(monkeypatch):
    prediction = dict(kind="single", prompt="Будет гол?", options=["Гол", "Нет гола"], points=2)
    questions = [
        dict(prediction, shuffle_options=False, solution=[result])
        for result in prediction["options"]
    ]
    questions.append(dict(prediction, solution=["Гол"]))
    data = Definition.model_validate(
        dict(title="Квиз", rounds=[dict(title="Моменты", questions=questions)])
    ).model_dump()
    monkeypatch.setattr(
        "fczhk.quiz.questions.SystemRandom.shuffle", lambda self, values: values.reverse()
    )
    goal, miss, default = prepare(data)["rounds"][0]["questions"]
    assert goal["options"] == miss["options"] == ["Гол", "Нет гола"]
    assert default["options"] == ["Нет гола", "Гол"]
    assert grade(goal, {"value": ["Гол"]}) == 2
    assert grade(miss, {"value": ["Гол"]}) == 0
    assert grade(miss, {"value": ["Нет гола"]}) == 2


def test_order_positions_and_matching_pairs_use_independent_scoring(call):
    order = dict(kind="order", prompt="Порядок", solution=list("ABCDEF"), points=1)
    pairs = dict(kind="pairs", prompt="Пары", items=list("1234"), solution=list("ABCD"), points=1)
    questions = [
        dict(order, per_position=True),
        pairs,
        dict(order, points=2),
        dict(pairs, all_or_nothing=True, points=2),
    ]
    template = dict(title="Квиз", rounds=[dict(title="Раунд", questions=questions)])
    data = call("POST", "/quiz/validate", template)
    positions, matches, exact, whole = prepare(data)["rounds"][0]["questions"]

    assert grade(positions, {"value": list("BACDEF")}) == 4
    assert grade(positions, {"value": list("ABCDEF")}) == 6
    assert grade(positions, {"value": list("ABC")}) == 3
    assert grade(positions, {"value": []}) == 0
    assert grade(dict(positions, penalty=1), {"value": list("BAC")}) == -1
    assert grade(matches, {"value": list("ABCD")}) == 4
    assert grade(matches, {"value": list("BACD")}) == 2
    assert grade(matches, {"value": ["A", "", "C", ""]}) == 2
    assert "per_position" not in exact
    assert grade(exact, {"value": list("BACDEF")}) == 0
    assert grade(exact, {"value": list("ABCDEF")}) == 2
    assert grade(whole, {"value": list("BACD")}) == 0
    assert grade(whole, {"value": list("ABCD")}) == 2
    for invalid in [dict(pairs, per_position=True), dict(order, per_position=True, all_or_nothing=True)]:
        template["rounds"][0]["questions"] = [invalid]
        call("POST", "/quiz/validate", template, expected=422)


def test_comma_scoring_defaults_and_custom_costs(call):
    question = dict(kind="commas", prompt="Запятые", solution=["Я знал, что мы победим, но ждал."])
    template = dict(title="Квиз", rounds=[dict(title="Раунд", questions=[question])])

    def validated():
        return prepare(call("POST", "/quiz/validate", template))["rounds"][0]["questions"][0]

    q = validated()
    assert q["points"] == q["penalty"] == q["missed_penalty"] == 1
    assert grade(q, {"value": ["2", "5"]}) == 2
    assert grade(q, {"value": ["2"]}) == 0
    assert grade(q, {"value": ["1"]}) == -3
    assert grade(q, {"value": []}) == -2

    question.update(points=3, penalty=2, missed_penalty=4)
    q = validated()
    assert grade(q, {"value": ["2", "3"]}) == -3
    assert grade(q, {"value": []}) == -8
    question.update(penalty=0)
    assert grade(validated(), {"value": ["2", "3"]}) == -1
    question.update(penalty=2, missed_penalty=0)
    assert grade(validated(), {"value": ["2", "3"]}) == 1
    assert grade(validated(), {"value": []}) == 0
    for invalid in (-1, 101, 0.5, True, "1"):
        question["missed_penalty"] = invalid
        call("POST", "/quiz/validate", template, expected=422)
    question.update(kind="text", missed_penalty=1)
    call("POST", "/quiz/validate", template, expected=422)


def test_comma_slots_restrict_answers_and_keep_the_key_private(call):
    question = dict(kind="commas", prompt="Запятые", solution=["Я знал, что мы победим, но ждал."])
    template = dict(title="Квиз", rounds=[dict(title="Раунд", mode="manual", questions=[question])])
    for slots in ([], [2], [2, 5, 5], [0, 2, 5], [2, 5, 7], [2, 5, True], [2, 5, "6"]):
        question["comma_slots"] = slots
        call("POST", "/quiz/validate", template, expected=422)
    question.update(kind="text", comma_slots=[2, 5])
    call("POST", "/quiz/validate", template, expected=422)
    question.update(kind="commas", comma_slots=[5, 2, 6, 1])
    url = start(call, template)
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    control(call, url)
    play = control(call, url)
    q = play["questions"][0]
    assert q["comma_slots"] == [1, 2, 5, 6]
    assert "solution" not in q and "," not in " ".join(q["words"])
    assert call("GET", url + "?display=board")["questions"][0] == q
    body = dict(round=0, question=0, revision=0)
    for value in (["3"], ["1", "4"], ["5", "5"]):
        call("PUT", url + "/answer", dict(**body, value=value), expected=400)
    call("PUT", url + "/answer", dict(**body, value=["2", "6"]))
    review = control(call, url, "close")
    assert "solution" not in review["questions"][0]
    reveal = control(call, url)
    assert reveal["questions"][0]["solution"] == ["2", "5"]
    assert reveal["teams"][0]["sheet"]["0"]["score"] == -1
    assert control(call, url, display="host")["teams"][0]["round_score"] == -1


def test_missed_commas_only_penalize_opened_questions(call):
    question = dict(kind="commas", prompt="Текст", solution=["Раз, два, три."], missed_penalty=3)
    definition = dict(
        title="Квиз",
        rounds=[dict(title="Раунд", mode="manual", questions=[question, question])],
    )
    url = start(call, definition)
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    control(call, url)
    play = control(call, url)
    assert len(play["questions"]) == 1
    assert play["questions"][0]["missed_penalty"] == 3
    assert "solution" not in play["questions"][0]
    review = control(call, url, "close")
    assert "score" not in review["teams"][0]["sheet"]["0"]
    sheet = call("GET", url + "?display=host")["teams"][0]["sheet"]
    assert sheet["0"]["score"] == -6
    assert sheet["1"]["score"] == 0
    assert control(call, url)["teams"][0]["sheet"]["0"]["score"] == -6
    control(call, url)
    assert control(call, url)["teams"][0]["score"] == -6


def test_host_edits_comma_rates_only_during_intro_without_leaking_keys(env, call):
    player = env[4]["player"]
    permissions(call, mode="public", hosts=[player])
    question = dict(
        kind="commas",
        prompt="Секрет",
        solution=["Мы знаем, что можем, и верим."],
        comma_slots=[1, 2, 4, 5],
    )
    template = dict(title="Квиз", rounds=[dict(title="Суперигра", questions=[question])])
    url = start(call, template, testing=False)
    path = url + "/comma-scoring"
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    lobby = call("GET", url)
    rate = dict(question=0, points=4, penalty=2, missed_penalty=1)
    update = dict(version=lobby["version"], rates=[rate])
    call("PUT", path, update, expected=409)
    intro = control(call, url)
    assert not intro["questions"]
    assert intro["comma_scoring"] == [dict(question=0, points=1, penalty=1, missed_penalty=1)]
    update["version"] = intro["version"]
    for invalid in [
        dict(points=0),
        dict(points=True),
        dict(penalty=-1),
        dict(missed_penalty=101),
        dict(penalty=0.5),
        dict(solution=[]),
    ]:
        call("PUT", path, {**update, "rates": [{**rate, **invalid}]}, expected=422)
    for rates in [[rate, rate], [dict(rate, question=1)]]:
        call("PUT", path, {**update, "rates": rates}, expected=400)
    permissions(call, mode="public")
    call("PUT", path, update, "player", 403)
    permissions(call, mode="public", hosts=[player])
    call("PUT", path, update, "player")
    call("PUT", path, update, expected=409)
    host = call("GET", url + "?display=host", role="player")
    assert host["comma_scoring"] == [dict(rate, correct=2, slots=4)]
    for display in ("board", "player"):
        view = call("GET", url + "?display=" + display)
        assert view["comma_scoring"] == [rate]
        assert not view["questions"] and "Секрет" not in str(view) and "solution" not in str(view)
    play = control(call, url)
    assert play["questions"][0]["points"] == 4 and not play["comma_scoring"]
    call("PUT", path, {**update, "version": play["version"]}, expected=409)
    call("PUT", url + "/answer", dict(round=0, question=0, value=["1", "2"], revision=0))
    control(call, url, "close")
    assert control(call, url)["teams"][0]["sheet"]["0"]["score"] == 1
    assert control(call, url, display="host")["teams"][0]["round_score"] == 1
    control(call, url)
    original = call("GET", "/quiz/templates/1")["definition"]["rounds"][0]["questions"][0]
    assert original["points"] == original["penalty"] == original["missed_penalty"] == 1


def test_timed_commas_reveal_only_rates_and_close_at_three_minutes(call, monkeypatch):
    stamp = db.now()
    monkeypatch.setattr(db, "now", lambda: stamp)
    permissions(call, mode="public")
    question = dict(
        kind="commas",
        prompt="Расставьте запятые",
        solution=["Один, два три, четыре, пять шесть."],
        points=2,
        penalty=4,
        missed_penalty=0,
        comma_slots=[1, 2, 3, 4, 5],
    )
    definition = dict(
        title="Квиз",
        rounds=[dict(title="Суперигра", questions=[question], mode="round", total=180, extra=0)],
    )
    url = start(call, definition)
    call("POST", url + "/teams", dict(action="create", name="Первая"))
    call("POST", url + "/teams", dict(action="create", name="Вторая"), "player")
    control(call, url)
    for display in ("player", "board"):
        intro = call("GET", url + "?display=" + display, role="player")
        assert intro["comma_scoring"] == [dict(question=0, points=2, penalty=4, missed_penalty=0)]
        assert not intro["questions"] and intro["limit"] is None
    stamp += timedelta(seconds=12)
    play = control(call, url)
    assert play["limit"] == stamp.timestamp() + 180 and play["deadline"] is None
    stamp += timedelta(seconds=179)
    body = dict(round=0, question=0, revision=0)
    call("PUT", url + "/answer", dict(body, value=["1", "3", "4"]))
    call("PUT", url + "/answer", dict(body, value=["1", "2", "3", "4", "5"]), "player")
    stamp += timedelta(seconds=1)
    review = call("GET", url, role="player")
    assert review["phase"] == "review" and "solution" not in review["questions"][0]
    call("PUT", url + "/answer", dict(body, value=[]), "player", 409)
    control(call, url)
    table = control(call, url, display="host")["teams"]
    assert [(t["round_score"], t["score"]) for t in table] == [(6, 6), (-2, -2)]
    assert control(call, url)["teams"][1]["score"] == -2


def test_negative_comma_score_reduces_total_and_next_wager(call):
    quiz = dict(
        title="Квиз",
        rounds=[
            dict(title="Разминка", questions=[dict(prompt="Ответ", solution=["да"], points=5)]),
            dict(
                title="Суперигра",
                questions=[
                    dict(
                        kind="commas",
                        prompt="Запятые",
                        solution=["Раз, два три, четыре пять."],
                        penalty=2,
                    )
                ],
            ),
            dict(title="Ва-банк", questions=[dict(kind="wager", prompt="Ставка", solution=["да"])]),
        ],
    )
    url = start(call, quiz)
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    control(call, url)
    control(call, url)
    call("PUT", url + "/answer", dict(round=0, question=0, value=["да"], revision=0))
    control(call, url, "close")
    control(call, url)
    assert control(call, url, display="host")["teams"][0]["score"] == 5
    control(call, url)
    control(call, url)
    call("PUT", url + "/answer", dict(round=1, question=0, value=["1", "2", "3", "4"], revision=0))
    review = control(call, url, "close")
    assert call("GET", url + "?display=host")["teams"][0]["sheet"]["0"]["score"] == -2
    call(
        "POST",
        url + "/score",
        dict(question=0, score=-4, team_ids=[1], version=review["version"]),
    )
    assert control(call, url)["teams"][0]["sheet"]["0"]["score"] == -4
    table = control(call, url, display="host")["teams"][0]
    assert (table["round_score"], table["score"]) == (-4, 1)
    control(call, url)
    control(call, url)
    player = call("GET", url)["teams"][0]
    assert "score" not in player and player["wager_budget"] == 1
    bet = dict(round=2, question=0, value=["нет"], revision=0)
    call("PUT", url + "/answer", dict(bet, stake=2), expected=400)
    call("PUT", url + "/answer", dict(bet, stake=1))
    control(call, url, "close")
    control(call, url)
    assert control(call, url, display="host")["teams"][0]["round_score"] == -1
    assert control(call, url)["teams"][0]["score"] == 0


def test_multiple_comma_texts_sum_signed_scores_after_corrections(call):
    q = dict(kind="commas", prompt="Запятые", solution=["Раз, два, три."])
    url = start(
        call, dict(title="Квиз", rounds=[dict(title="Тексты", mode="round", questions=[q, q])])
    )
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    intro = control(call, url)
    rates = intro["comma_scoring"]
    call(
        "PUT", url + "/comma-scoring", dict(version=intro["version"], rates=rates[:1]), expected=400
    )
    rates[0]["points"] = 2
    call("PUT", url + "/comma-scoring", dict(version=intro["version"], rates=rates))
    control(call, url)
    call("PUT", url + "/answer", dict(round=0, question=0, value=["1", "2"], revision=0))
    review = control(call, url, "close")
    call("POST", url + "/score", dict(version=review["version"], question=0, score=1, team_ids=[1]))
    control(call, url)
    control(call, url)
    table = control(call, url, display="host")["teams"][0]
    assert (table["round_score"], table["score"]) == (-1, -1)


def test_legacy_commas_keep_zero_missed_penalty_when_opened_or_copied(env, call):
    definition = call("GET", "/quiz/example")
    definition["rounds"] = [definition["rounds"][1]]
    question = definition["rounds"][0]["questions"][0]
    del question["missed_penalty"]
    assert grade(prepare(definition)["rounds"][0]["questions"][0], {"value": ["1"]}) == -1
    with env[1]() as conn, conn.begin():
        old = QuizTemplate(definition=definition)
        conn.add(old)
        conn.flush()
        template_id = old.id
    original = call("GET", f"/quiz/templates/{template_id}")
    copied = call("POST", "/quiz/validate", original["definition"])
    assert copied["rounds"][0]["questions"][0]["missed_penalty"] == 0
    assert grade(prepare(copied)["rounds"][0]["questions"][0], {"value": []}) == 0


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


def test_round_videos_follow_stages_without_leaking_answers(env, call, monkeypatch):
    stamp = db.now()
    monkeypatch.setattr(db, "now", lambda: stamp)
    _, _, client, tokens, ids = env
    permissions(call, testers=[ids["player"]])
    host = {"Authorization": "Bearer " + tokens["admin"]}
    player = {"Authorization": "Bearer " + tokens["player"]}

    def upload():
        r = client.post(
            "/api/quiz/media",
            headers={**host, "Content-Type": "video/mp4"},
            content=b"\0\0\0\x18ftypisom",
        )
        assert r.status_code == 201
        return dict(r.json(), autoplay=True)

    intro, question, outro, answer = [upload() for _ in range(4)]
    answer["on_answer"] = True
    q = dict(
        prompt="Кто?",
        solution=["Александр", "Саша"],
        media=[question, answer],
        points=2,
        seconds=75,
    )
    settings = dict(
        title="Видео",
        intro_seconds=5,
        intro_video=intro,
        outro_video=outro,
        extra=60,
        questions=[q],
    )
    second = dict(
        title="Второй",
        intro_video=dict(intro, send_to_players=True, autoplay=False),
        questions=[dict(prompt="Вопрос", solution=["x"])],
    )
    for invalid, status in [
        (dict(intro, id="0" * 36), 400),
        (dict(outro, mime="audio/mp4"), 422),
        (answer, 422),
    ]:
        call(
            "POST",
            "/quiz/validate",
            dict(title="Игра", rounds=[dict(settings, outro_video=invalid)]),
            expected=status,
        )
    url = start(call, dict(title="Игра", rounds=[settings, second]))
    call("POST", url + "/teams", dict(action="create", name="A"), "player")

    def board():
        return call("GET", url + "?display=board")

    def media(item, grant=False):
        return (
            "/api/quiz/media/"
            + item["id"]
            + ("/playback" if grant else "")
            + "?game_id="
            + url.split("/")[-1]
        )

    def pause(item, status=200):
        call(
            "POST",
            url + "/video",
            dict(media_id=item["id"], playing=False, position=2, version=board()["version"]),
            expected=status,
        )

    assert "round_video" not in board()
    assert client.get(media(intro), headers=host).status_code == 404
    control(call, url)
    state = board()
    assert state["phase"] == "intro" and state["questions"] == [] and state["deadline"] is None
    assert state["round_video"] == intro and state["video"]["media_id"] == intro["id"]
    for display in ("board", "player"):
        data = call("GET", url + "?display=" + display, role="player")
        assert "round_video" not in data and "video" not in data
    assert client.get(media(intro), headers=player).status_code == 404
    assert client.post(media(intro, True), headers=player).status_code == 403
    assert client.post(media(outro, True), headers=host).status_code == 404
    grant = client.post(media(intro, True), headers=host).json()
    path = media(intro) + "&play=" + grant["handle"]
    assert client.get(path).status_code == 200
    pause(outro, 404)
    pause(intro)
    stamp += timedelta(seconds=300)
    assert board()["phase"] == "intro" and not board()["video"]["playing"]
    control(call, url)
    state = board()
    assert client.get(path).status_code == 404
    assert (
        state["video"]["media_id"] == question["id"] and state["deadline"] == stamp.timestamp() + 75
    )
    assert "round_video" not in state and "solution" not in state["questions"][0]
    pause(intro, 404)
    pause(answer, 404)
    body = dict(round=0, question=0, value=["САША"], revision=0)
    call("PUT", url + "/answer", body, "player")
    stamp += timedelta(seconds=75)
    assert board()["phase"] == "extra" and "video" not in board()
    assert client.get(media(outro), headers=host).status_code == 404
    stamp += timedelta(seconds=60)
    state = board()
    assert state["phase"] == "review" and state["deadline"] is None
    assert state["round_video"] == outro and state["video"]["media_id"] == outro["id"]
    assert answer["id"] not in str(state) and "solution" not in state["questions"][0]
    assert client.get(media(outro), headers=host).status_code == 200
    assert client.get(media(outro), headers=player).status_code == 404
    assert client.post(media(answer, True), headers=host).status_code == 404
    pause(answer, 404)
    call("PUT", url + "/answer", body, "player", 409)
    team = call("GET", url + "?display=host")["teams"][0]
    assert team["sheet"]["0"]["score"] == 2
    call(
        "POST",
        url + "/score",
        dict(team_ids=[team["id"]], question=0, score=1, version=state["version"]),
    )
    stamp += timedelta(seconds=600)
    assert board()["phase"] == "review" and board()["video"] == state["video"]
    data = call("GET", url, role="player")
    assert "score" not in data["teams"][0]["sheet"]["0"] and "round_video" not in data
    control(call, url)
    state = board()
    assert state["phase"] == "reveal" and state["video"]["media_id"] == answer["id"]
    assert state["questions"][0]["solution"] == ["Александр"]
    assert client.get(media(outro), headers=host).status_code == 404
    assert call("GET", url, role="player")["teams"][0]["sheet"]["0"]["score"] == 1
    pause(outro, 404)
    assert control(call, url)["phase"] == "table"
    assert "video" not in board()
    control(call, url)
    assert "video" not in board()
    assert call("GET", url, role="player")["round_video"]["id"] == intro["id"]
    assert client.post(media(intro, True), headers=player).status_code == 200
    pause(intro)
    control(call, url)
    assert client.get(media(intro), headers=player).status_code == 404


def test_music_parts_and_reveal_files(env, call, monkeypatch):
    stamp = db.now()
    monkeypatch.setattr(db, "now", lambda: stamp)
    _, _, client, tokens, ids = env
    permissions(call, testers=[ids["player"]])
    host = {"Authorization": "Bearer " + tokens["admin"]}
    player = {"Authorization": "Bearer " + tokens["player"]}

    def upload(mime):
        response = client.post(
            "/api/quiz/media", content=b"\0\0\0\x18ftypM4A ", headers={**host, "Content-Type": mime}
        )
        assert response.status_code == 201
        return response.json()

    question = dict(upload("audio/x-m4a"), autoplay=True)
    clip = dict(upload("audio/m4a"), on_answer=True, autoplay=True)
    cover = dict(upload("image/png"), on_answer=True)
    next_cover = dict(upload("image/png"), on_answer=True)
    shared = dict(upload("audio/mp4"), send_to_players=True, autoplay=True)
    assert question["mime"] == clip["mime"] == "audio/mp4"
    music = dict(
        kind="parts",
        prompt="Трек",
        items=["Исполнитель", "Название"],
        solution=["Группа", "Жёлтый"],
        part_aliases=[["Группа 1"], ["Yellow"]],
        media=[question, cover, clip],
    )
    definition = dict(
        title="Игра",
        rounds=[
            dict(
                title="Музыка",
                auto=True,
                seconds=45,
                extra=60,
                questions=[music, dict(music, media=[shared, next_cover])],
            )
        ],
    )
    for patch in (
        dict(part_aliases=[["один"]]),
        dict(media=[question, dict(shared, autoplay=True)]),
        dict(media=[dict(cover, autoplay=True)]),
    ):
        bad = dict(title="Игра", rounds=[dict(title="Раунд", questions=[dict(music, **patch)])])
        call("POST", "/quiz/validate", bad, expected=422)
    url = start(call, definition)
    call("POST", url + "/teams", dict(action="create", name="A"), "player")

    def media_path(item, suffix=""):
        return "/api/quiz/media/" + item["id"] + suffix + "?game_id=" + url.split("/")[-1]

    control(call, url)
    control(call, url)
    data = call("GET", url, role="player")
    board = call("GET", url + "?display=board")
    assert data["questions"][0]["media"] == [] and "video" not in data
    assert board["video"]["media_id"] == question["id"] and board["video"]["playing"]
    assert board["questions"][0]["media"] == [question]
    for view in (data, board, call("GET", url + "?display=host")):
        assert not any(
            key in str(view)
            for key in ("part_aliases", "Yellow", "Группа", cover["id"], clip["id"])
        )
    for file in (question, clip, cover):
        assert client.get(media_path(file), headers=player).status_code == 404
        assert client.post(media_path(file, "/playback"), headers=player).status_code == 403
    assert client.post(media_path(clip, "/playback"), headers=host).status_code == 404
    cmd = dict(media_id=clip["id"], playing=True, position=0, version=board["version"])
    call("POST", url + "/video", cmd, expected=404)
    call("POST", url + "/video", dict(cmd, media_id=question["id"], playing=False))
    assert not call("GET", url + "?display=board")["video"]["playing"]
    answer = dict(round=0, question=0, value=["  ГРУППА   1 ", "yellow!"], revision=0)
    call("PUT", url + "/answer", answer, "player")
    stamp += timedelta(seconds=45)
    board = call("GET", url + "?display=board")
    assert board["index"] == 1 and board["video"]["media_id"] == shared["id"]
    assert board["video"]["at"] == stamp.timestamp() + 1.5
    assert client.post(media_path(shared, "/playback"), headers=player).status_code == 200
    call("PUT", url + "/answer", dict(answer, question=1, value=["Yellow", "желтый"]), "player")
    stamp += timedelta(seconds=45)
    assert call("GET", url)["phase"] == "extra"
    stamp += timedelta(seconds=60)
    assert call("GET", url)["phase"] == "review"
    for file in (cover, clip, next_cover):
        assert client.get(media_path(file), headers=player).status_code == 404
    assert "part_aliases" not in str(call("GET", url + "?display=host"))
    recap = control(call, url, "recap", display="board")
    assert recap["phase"] == "recap" and recap["index"] == 0
    assert recap["questions"][0]["media"] == [question]
    assert "solution" not in recap["questions"][0] and "video" not in recap
    assert recap["deadline"] is None and recap["limit"] is None
    data = call("GET", url, role="player")
    assert data["questions"][0]["media"] == []
    assert "score" not in data["teams"][0]["sheet"]["0"]
    call("PUT", url + "/answer", answer, "player", 409)
    call("PUT", url + "/submission", dict(round=0, submitted=False), "player", 409)
    call("POST", url + "/control", dict(version=recap["version"], action="recap"), expected=409)
    assert client.get(media_path(cover), headers=player).status_code == 404
    assert client.post(media_path(clip, "/playback"), headers=host).status_code == 404
    call("POST", url + "/video", dict(cmd, version=recap["version"], media_id=question["id"]))
    control(call, url)
    board = call("GET", url + "?display=board")
    assert board["video"]["media_id"] == clip["id"] and board["video"]["playing"]
    assert board["questions"][0]["media"] == [cover, clip]
    call(
        "POST",
        url + "/video",
        dict(cmd, media_id=question["id"], version=board["version"]),
        expected=404,
    )
    data = call("GET", url, role="player")
    assert data["teams"][0]["sheet"]["0"]["score"] == 2
    assert "score" not in data["teams"][0]["sheet"]["1"]
    assert data["questions"][0]["media"] == [cover]
    assert client.get(media_path(cover), headers=player).status_code == 200
    assert client.get(media_path(clip), headers=player).status_code == 404
    assert client.get(media_path(next_cover), headers=player).status_code == 404
    control(call, url, "recap")
    data = call("GET", url, role="player")
    assert data["phase"] == "recap" and data["index"] == 1
    assert data["questions"][1]["media"] == [shared]
    assert "solution" not in data["questions"][1]
    assert data["questions"][0]["media"] == [cover]
    assert data["teams"][0]["sheet"]["0"]["score"] == 2
    assert "score" not in data["teams"][0]["sheet"]["1"]
    assert client.get(media_path(next_cover), headers=player).status_code == 404
    control(call, url)
    assert client.get(media_path(next_cover), headers=player).status_code == 200
    assert call("GET", url, role="player")["teams"][0]["sheet"]["1"]["score"] == 1
    assert control(call, url)["teams"][0]["score"] == 3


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


def test_fixed_stakes_on_each_prediction(call):
    question = dict(
        kind="single",
        fixed_stakes=True,
        prompt="Кто победил?",
        options=["Белые", "Чёрные"],
        solution=["Белые"],
    )
    template = dict(
        title="Квиз", rounds=[dict(title="Ставки", mode="round", extra=0, questions=[question] * 6)]
    )
    for bad in [dict(penalty=2), dict(kind="multiple"), dict(fixed_stakes="true")]:
        invalid = dict(template, rounds=[dict(title="Ставки", questions=[dict(question, **bad)])])
        call("POST", "/quiz/validate", invalid, expected=422)
    url = start(call, template)
    call("POST", url + "/teams", dict(action="create", name="Тест"))
    control(call, url)
    q = control(call, url)["questions"][0]
    assert q["points"] == 2 and q["fixed_stakes"] and "solution" not in q
    a = dict(round=0, question=0, value=["Белые"], revision=0)
    for stake in (0, 1, 3, 5, 100):
        call("PUT", url + "/answer", dict(a, stake=stake), expected=400)
    for bad in (["Ничья"], ["Белые", "Чёрные"], [""]):
        call("PUT", url + "/answer", dict(a, value=bad, stake=4), expected=400)
    for i, (value, stake) in enumerate(
        [(["Белые"], 2), (["Белые"], 2), (["Чёрные"], 2), (["Чёрные"], 4), ([], 4)]
    ):
        call("PUT", url + "/answer", dict(a, question=i, value=value, stake=stake))
    call("PUT", url + "/answer", dict(a, question=1, revision=1, stake=4))
    call("PUT", url + "/answer", dict(a, question=1, revision=1, stake=2), expected=409)
    call("PUT", url + "/submission", dict(round=0, submitted=True))
    call("PUT", url + "/answer", dict(a, question=1, revision=2, stake=2), expected=409)
    review = control(call, url, "close")
    assert "score" not in review["teams"][0]["sheet"]["0"]
    sheet = call("GET", url + "?display=host")["teams"][0]["sheet"]
    assert [sheet[str(i)]["score"] for i in range(6)] == [4, 6, -2, -4, 0, 0]
    for i in range(6):
        assert control(call, url)["index"] == i
    assert control(call, url, display="host")["teams"][0]["round_score"] == 4


def test_fixed_stakes_do_not_reserve_or_require_wager_balance(call):
    q = dict(kind="single", fixed_stakes=True, prompt="Кто?", options=["А", "Б"], solution=["А"])
    wager = dict(kind="wager", prompt="Ва-банк", solution=["да"])
    quiz = dict(
        title="Квиз",
        rounds=[
            dict(title="Старт", questions=[q]),
            dict(title="Финал", mode="round", questions=[q, wager]),
        ],
    )
    url = start(call, quiz)
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    control(call, url)
    control(call, url)
    bet = dict(round=0, question=0, revision=0, value=["А"], stake=2)
    call("PUT", url + "/answer", bet)
    control(call, url, "close")
    control(call, url)
    assert control(call, url, display="host")["teams"][0]["score"] == 4
    control(call, url)
    control(call, url)
    call("PUT", url + "/answer", dict(bet, round=1, value=["Б"], stake=4))
    all_in = dict(bet, round=1, question=1, value=["нет"])
    call("PUT", url + "/answer", dict(all_in, stake=5), expected=400)
    call("PUT", url + "/answer", dict(all_in, stake=4))
    control(call, url, "close")
    control(call, url)
    control(call, url)
    assert control(call, url)["teams"][0]["score"] == -4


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
    table = control(call, url, display="host")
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


def test_quiz_picture_sizes_are_private_preserve_source_and_reuse_disk_cache(env, call):
    from io import BytesIO

    from PIL import Image

    cfg, _, client, tokens, ids = env
    permissions(call, testers=[ids["player"]])
    original = BytesIO()
    Image.new("RGB", (2400, 1200), (90, 110, 30)).save(original, "PNG")
    admin = {"Authorization": "Bearer " + tokens["admin"], "Content-Type": "image/png"}
    player = {"Authorization": "Bearer " + tokens["player"]}
    item = client.post("/api/quiz/media", content=original.getvalue(), headers=admin).json()
    path = "/api/quiz/media/" + item["id"]
    definition = dict(
        title="Игра",
        rounds=[
            dict(
                title="Раунд",
                questions=[
                    dict(prompt="Фото", solution=["Ответ"], media=[item]),
                ],
            )
        ],
    )
    url = start(call, definition)
    game_id = url.split("/")[-1]
    for size, width in [("phone", 1080), ("screen", 2048)]:
        src = path + "?size=" + size
        response = client.get(src, headers=admin)
        assert response.headers["content-type"] == "image/webp"
        assert response.headers["cache-control"] == "no-store"
        assert Image.open(BytesIO(response.content)).size == (width, width // 2)
        assert len(response.content) < len(original.getvalue())
        assert client.get(src, headers=player).status_code == 403
        assert client.get(src + "&game_id=" + game_id, headers=player).status_code == 404
    assert client.get(path, headers=admin).content == original.getvalue()
    assert client.get(path + "?size=invalid", headers=admin).status_code == 422
    cached = cfg.quiz_media_dir / ".pictures-v1"
    before = {p.name: p.stat().st_mtime_ns for p in cached.iterdir()}
    assert len(before) == 2
    call("POST", url + "/teams", dict(action="create", name="А"))
    control(call, url)
    control(call, url)
    src = path + "?size=phone&game_id=" + game_id
    assert client.get(src, headers=player).status_code == 200
    assert {p.name: p.stat().st_mtime_ns for p in cached.iterdir()} == before
    permissions(call, "hidden")
    assert client.get(src, headers=player).status_code == 404
    assert (cfg.quiz_media_dir / item["id"]).read_bytes() == original.getvalue()


def test_quiz_watch_releases_transaction_and_checks_access_again(env, call):
    from concurrent.futures import ThreadPoolExecutor
    from time import sleep

    permissions(call, testers=[env[4]["player"]])
    url = start(
        call,
        dict(
            title="Игра",
            rounds=[
                dict(
                    title="Раунд",
                    questions=[
                        dict(prompt="Один", solution=["Ответ"]),
                    ],
                )
            ],
        ),
    )
    call("POST", url + "/teams", dict(action="create", name="Клуб"))
    current = call("GET", url, role="player")

    def waiting(state):
        return url + "?since=" + state["cursor"] + "&wait_ms=4800"

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(call, "GET", waiting(current), role="player")
        sleep(0.1)
        assert not future.done()
        intro = control(call, url)
        result = future.result(timeout=2)
        assert result["phase"] == "intro" and result["cursor"] == intro["cursor"]
        assert intro["cursor"] != current["cursor"]
        assert call("GET", waiting(current))["phase"] == "intro"
        future = pool.submit(call, "GET", waiting(intro), role="player", expected=404)
        sleep(0.1)
        assert not future.done()
        permissions(call, "hidden")
        control(call, url)
        assert future.result(timeout=2)["detail"] == "Не найдено"


def test_score_visibility_by_round_and_tv_override(call):
    permissions(call, "public")
    url = start(
        call,
        dict(
            title="Кубок",
            rounds=[
                dict(
                    title=str(i),
                    extra=0,
                    seconds=300,
                    questions=[dict(prompt="Вопрос", solution=["да"])],
                )
                for i in range(1, 11)
            ],
        ),
    )
    for role in ("admin", "player"):
        call("POST", url + "/teams", dict(action="create", name=role), role)

    def view(display="player", role="player"):
        return call("GET", url + "?display=" + display, role=role)

    def hidden(g):
        assert [t["id"] for t in g["teams"]] == [1, 2]
        assert all(
            not {"score", "place", "round_score", "wager_budget"}.intersection(t)
            for t in g["teams"]
        )

    for n in range(1, 11):
        intro = control(call, url)
        assert intro["show_totals"] is (n in (4, 8, 10))
        assert not intro["show_round_scores"]
        hidden(intro)
        play = control(call, url)
        if n == 2:
            for cmd in ("show_scores", "hide_scores", "show_round_scores", "hide_round_scores"):
                call(
                    "POST",
                    url + "/control",
                    dict(action=cmd, version=play["version"]),
                    "player",
                    403,
                )
            tv = control(call, url, "show_scores", display="board")
            assert tv["board_scores"] and tv["deadline"] == play["deadline"]
            assert [(t["id"], t["score"]) for t in tv["teams"]] == [(2, 1), (1, 0)]
            assert all("round_score" not in t for t in tv["teams"])
            assert view("host", "admin")["board_scores"]
            hidden(view())
            hidden(view("board"))
            assert "board_scores" not in view()
            hidden(control(call, url, "hide_scores", display="board"))
            control(call, url, "pause")
            paused = control(call, url, "show_scores", display="board")
            assert paused["paused_at"] and paused["phase"] == "play"
            control(call, url, "resume")
        call(
            "PUT",
            url + "/answer",
            dict(round=n - 1, question=0, value=["да"], revision=0),
            "player",
        )
        control(call, url, "close")
        if n == 2:
            assert "board_scores" not in view("board", "admin")
            # The round under review does not contribute to a TV override.
            assert control(call, url, "show_scores", display="board")["teams"][0]["score"] == 1
        reveal = control(call, url)
        hidden(reveal)
        assert view()["teams"][1]["sheet"]["0"]["score"] == 1
        control(call, url)
        assert view("host", "admin")["teams"][0]["round_score"] == 1
        for g in [view(), view("board", "admin")]:
            if n in (4, 8, 10):
                assert [t["score"] for t in g["teams"]] == [n, 0]
                assert all("round_score" not in t for t in g["teams"])
            else:
                hidden(g)
        if n in (3, 4):
            control(call, url, "show_round_scores")
            for g in [view(), view("board", "admin")]:
                assert [(t["round_score"], t["place"]) for t in g["teams"]] == [(1, 1), (0, 2)]
                assert ("score" in g["teams"][0]) is (n == 4)
            if n == 3:
                control(call, url, "hide_round_scores")
                hidden(view())
    final = control(call, url)
    assert final["phase"] == "finished" and final["teams"][0]["score"] == 10
    assert "round_score" not in final["teams"][0]


def test_score_settings_override_defaults_but_final_is_always_public_to_players(call):
    rounds = [
        dict(
            title=str(i),
            questions=[dict(prompt="Кто?", solution=["я"])],
            extra=0,
            show_totals=i == 1,
            show_round_scores=i == 2,
        )
        for i in range(1, 6)
    ]
    url = start(call, dict(title="Игра", rounds=rounds))
    call("POST", url + "/teams", dict(action="create", name="Команда"))
    for n in range(1, 6):
        for phase in ("intro", "play", "review", "reveal", "table"):
            g = control(call, url)
            assert g["phase"] == phase
        t = g["teams"][0]
        assert ("score" in t) is (n in (1, 5))
        assert ("round_score" in t) is (n == 2)
        assert ("place" in t) is (n in (1, 2, 5))


def test_custom_review_keeps_private_notes_and_chat_separate(call):
    permissions(call, mode="public")
    question = dict(
        prompt="Текст",
        solution=["Ответ", "Вариант"],
        host_note="Пометка",
        answer_chat="Первая строка\nВторая строка",
    )
    url = start(
        call,
        dict(
            title="Тест",
            rounds=[
                dict(title="С повтором", review_mode="repeat", questions=[question, question]),
                dict(title="Без повтора", review_mode="direct", questions=[question]),
            ],
        ),
    )
    call("POST", url + "/teams", dict(action="create", name="A"), "player")
    control(call, url)
    control(call, url)
    control(call, url)
    review = control(call, url, "close", display="host")
    assert review["questions"][0]["host_note"] == "Пометка"
    assert "Пометка" not in str(call("GET", url + "?display=board"))
    for i in [0, 1]:
        recap = control(call, url, display="host")
        assert recap["phase"] == "recap" and recap["index"] == i
        assert recap["questions"][i]["host_note"] == "Пометка"
        for query, role in (("?display=board", "admin"), ("", "player")):
            data = call("GET", url + query, role=role)
            assert "Пометка" not in str(data)
            assert not any({"solution", "answer_chat"} & q.keys() for q in data["questions"][i:])
        call(
            "PUT",
            url + "/answer",
            dict(round=0, question=i, revision=0, value=["x"]),
            "player",
            409,
        )
        reveal = control(call, url, display="board")
        assert reveal["phase"] == "reveal" and "Пометка" not in str(reveal)
        for data in (reveal, call("GET", url, role="player")):
            assert data["questions"][i]["solution"] == ["Ответ"]
            assert data["questions"][i]["answer_chat"] == question["answer_chat"]
            assert "Пометка" not in str(data)
    for phase in ["table", "intro", "play"]:
        assert control(call, url)["phase"] == phase
    review = control(call, url, "close")
    call("POST", url + "/control", dict(version=review["version"], action="recap"), expected=409)
    assert control(call, url)["phase"] == "reveal"


def test_reveal_comparison_authorizes_both_images_only_after_answer(env, call):
    from tests.test_avatars import photo

    _, _, client, tokens, ids = env
    permissions(call, testers=[ids["player"]])

    def upload():
        return client.post(
            "/api/quiz/media",
            content=photo(),
            headers={"Content-Type": "image/png", "Authorization": "Bearer " + tokens["admin"]},
        ).json()

    original, edited = dict(upload(), on_answer=True), upload()
    assert original["id"] != edited["id"]
    q = dict(prompt="Сравнить", solution=["Ключ"], media=[original, edited])
    url = start(
        call, dict(title="Тест", rounds=[dict(title="Пара", review_mode="compare", questions=[q])])
    )
    call("POST", url + "/teams", dict(action="create", name="A"))

    def get(m):
        return client.get(
            "/api/quiz/media/" + m["id"] + "?game_id=" + url.split("/")[-1],
            headers={"Authorization": "Bearer " + tokens["player"]},
        ).status_code

    control(call, url)
    assert control(call, url)["questions"][0]["media"] == [edited]
    assert get(edited) == 200 and get(original) == 404
    review = control(call, url, "close")
    assert get(original) == 404
    call("POST", url + "/control", dict(version=review["version"], action="recap"), expected=409)
    assert control(call, url, display="board")["questions"][0]["media"] == [edited, original]
    assert call("GET", url, role="player")["questions"][0]["media"] == [edited, original]
    assert get(original) == get(edited) == 200


def test_gradual_reveal_tracks_real_and_empty_gaps_without_revealing_score(call, monkeypatch):
    stamp = db.now()
    monkeypatch.setattr(db, "now", lambda: stamp)
    permissions(call, mode="public")
    q = dict(
        prompt="Запятые",
        kind="commas",
        solution=["а, б в г, д."],
        comma_slots=[1, 3, 4],
        points=2,
        penalty=4,
        missed_penalty=0,
        explanation="Итог",
    )
    url = start(
        call,
        dict(
            title="Тест",
            rounds=[
                dict(title="Финал", review_mode="gradual", reveal_seconds=15, questions=[q, q])
            ],
        ),
    )
    call("POST", url + "/teams", dict(action="create", name="A"))
    control(call, url)
    control(call, url)
    call("PUT", url + "/answer", dict(round=0, question=0, revision=0, value=["1", "3"]))
    control(call, url)
    control(call, url, "close")
    g = control(call, url)
    assert g["questions"][0]["solution"] == [] and "score" not in g["teams"][0]["sheet"]["0"]
    assert g["comma_progress"]["total"] == 3 and "Итог" not in str(g)
    call("POST", url + "/control", dict(version=g["version"], action="next"), expected=409)
    stamp += timedelta(seconds=0.7)
    paused = control(call, url, "pause")
    assert paused["questions"][0]["solution"] == ["1"]
    stamp += timedelta(seconds=5)
    assert control(call, url, "resume")["comma_progress"]["shown"] == 1
    stamp += timedelta(seconds=0.6)
    board = call("GET", url + "?display=board")
    assert board["comma_progress"]["through"] == 3 and board["questions"][0]["solution"] == ["1"]
    stamp += timedelta(seconds=0.6)
    g = call("GET", url)
    assert g["comma_progress"]["next_at"] is None and g["questions"][0]["solution"] == ["1", "4"]
    assert g["teams"][0]["sheet"]["0"]["score"] == -2 and g["questions"][0]["explanation"] == "Итог"
    assert control(call, url)["comma_progress"]["shown"] == 0
    fast = control(call, url, "finish_commas")
    assert fast["questions"][1]["solution"] == ["1", "4"] and fast["phase"] == "reveal"
    assert control(call, url)["phase"] == "table"


def opening_template(env, call):
    cfg, _, client, tokens, _ = env
    cfg.bot_username = "club_bot"
    headers = {"Authorization": "Bearer " + tokens["admin"], "Content-Type": "image/png"}
    definition = call("GET", "/quiz/example")
    definition["slides"] = [
        dict(
            image=client.post("/api/quiz/media", content=b"img", headers=headers).json(), note=note
        )
        for note in ("Только на пульте", "Финальная пауза")
    ]
    t = call("POST", "/quiz/templates", definition, expected=201)
    return dict(template_id=t["id"], version=t["version"]), definition


def test_private_opening_then_public_registration_in_same_game(env, call):
    player = env[4]["player"]
    settings = permissions(call, "hidden", testers=[player])
    template, definition = opening_template(env, call)
    slides = definition["slides"]
    assert call("GET", "/quiz/templates")[0]["slides"] == 2
    game = call("POST", "/quiz/openings", template, expected=201)
    url = f"/quiz/games/{game['id']}"
    call("POST", "/quiz/games", template, expected=409)
    call("POST", "/quiz/openings", template, expected=409)
    call("PUT", "/quiz/access", dict(settings, mode="public"), expected=409)
    assert "quiz" not in call("GET", "/me", role="player")
    for route in ["/quiz/games", url, url + "?display=board", url + "?display=host"]:
        call("GET", route, role="player", expected=404)
    call("POST", url + "/teams", dict(action="create", name="А"), "player", 404)
    call("POST", url + "/teams", dict(action="create", name="А"), expected=409)
    board = call("GET", url + "?display=board")
    assert set(board) == {
        "cursor",
        "id",
        "server_time",
        "version",
        "phase",
        "index",
        "image",
        "preload",
    }
    assert board["phase"] == "opening" and board["image"] == slides[0]["image"]
    assert board["preload"] == slides[1]["image"]
    assert "note" not in call("GET", url)
    assert call("GET", url + "?display=host")["note"] == slides[0]["note"]
    for action in ("next", "previous_slide", "register", "show_scores", "close"):
        call("POST", url + "/control", dict(action=action, version=board["version"]), expected=409)
    # Template edits do not affect a running show.
    call("PUT", "/quiz/templates/1", dict(version=1, definition=dict(definition, slides=[])))
    last = control(call, url, "next_slide", display="host")
    assert last["index"] == 1 and last["note"] == slides[1]["note"]
    assert "preload" not in call("GET", url + "?display=board")
    call("POST", url + "/control", dict(action="next_slide", version=last["version"]), expected=409)
    assert control(call, url, "previous_slide")["index"] == 0
    control(call, url, "next_slide")
    call("POST", url + "/control", dict(action="register", version=last["version"]), expected=409)
    assert call("GET", "/quiz/access") == settings
    lobby = control(call, url, "register", display="board")
    assert lobby["phase"] == "lobby" and lobby["invite"].endswith("?startapp=quiz")
    assert not lobby["testing"] and lobby["index"] == 0 and not lobby["questions"]
    assert call("GET", "/quiz/access") == dict(
        settings, mode="public", version=settings["version"] + 1
    )
    assert call("GET", "/me", role="player")["quiz"]["mode"] == "public"
    assert call("GET", "/quiz/games", role="player")[0]["id"] == game["id"]
    assert slides[0]["note"] not in str(call("GET", url, role="player"))
    path = "/quiz/media/" + slides[0]["image"]["id"]
    call("GET", path, role="player", expected=403)
    call("GET", path + f"?game_id={game['id']}", role="player", expected=404)
    call("POST", url + "/control", dict(action="register", version=lobby["version"]), expected=409)
    call("POST", url + "/teams", dict(action="create", name="А"), "player")
    assert control(call, url)["phase"] == "intro"
    assert control(call, url)["phase"] == "play"


def test_opening_requires_closed_access_and_cancellation_does_not_publish(env, call):
    template, definition = opening_template(env, call)
    call("POST", "/quiz/openings", dict(template, version=2), expected=409)
    game = call("POST", "/quiz/openings", template, expected=201)
    url = f"/quiz/games/{game['id']}"
    call("POST", url + "/control", dict(action="cancel", version=1))
    assert call("GET", "/quiz/games") == []
    assert call("GET", "/quiz/access")["mode"] == "hidden"
    assert "quiz" not in call("GET", "/me", role="player")
    ordinary = call("POST", "/quiz/games", dict(template, testing=False), expected=201)
    url = f"/quiz/games/{ordinary['id']}"
    assert call("GET", url)["testing"] and call("GET", url)["phase"] == "lobby"
    call("POST", url + "/control", dict(action="register", version=1), expected=409)
    call("POST", url + "/control", dict(action="cancel", version=1))
    definition["slides"] = []
    call("PUT", "/quiz/templates/1", dict(definition=definition, version=1))
    call("POST", "/quiz/openings", dict(template, version=2), expected=400)
    player = env[4]["player"]
    permissions(call, "testing", testers=[player], hosts=[player])
    call("POST", "/quiz/openings", template, role="player", expected=403)
    call("POST", "/quiz/openings", template, expected=409)
    call("POST", "/quiz/openings", dict(template, version=2), expected=400)
    permissions(call, "public")
    call("POST", "/quiz/openings", template, expected=409)


def test_opening_validates_slide_attachments(env, call):
    _, definition = opening_template(env, call)
    image = definition["slides"][0]["image"]
    for slide in [
        dict(image=dict(image, mime="video/mp4")),
        dict(image=dict(image, on_answer=True)),
        dict(image=image, note="x" * 3001),
    ]:
        call("POST", "/quiz/validate", dict(definition, slides=[slide]), expected=422)
    call("POST", "/quiz/validate", dict(definition, slides=[dict(image=image)] * 61), expected=422)
    for wrong in [dict(image, id="a" * 36), dict(image, mime="image/jpeg")]:
        call("POST", "/quiz/templates", dict(definition, slides=[dict(image=wrong)]), expected=400)


def test_only_configured_host_may_open_club_access_before_game(env, call):
    cfg, factory, _, tokens, ids = env
    with factory() as conn, conn.begin():
        staff = Player(alias="Второй ведущий", telegram_id=103, admin_access=True)
        conn.add(staff)
        conn.flush()
        tokens["staff"] = create_session(conn, cfg, staff)
        both = [ids["player"], staff.id]
    url = "/quiz/access/open"
    closed = permissions(call, testers=both, hosts=both)
    body = {"version": closed["version"]}
    call("POST", url, body, "player", 403)
    cfg.quiz_publisher_id = 102
    assert "publish_version" not in call("GET", "/me", role="staff")["quiz"]
    call("POST", url, body, "staff", 403)
    me = call("GET", "/me", role="player")
    assert not me.get("is_owner") and not me.get("is_admin")
    assert me["quiz"]["publish_version"] == body["version"]
    call("GET", "/quiz/access", role="player", expected=403)
    call("PUT", "/quiz/access", dict(closed, mode="public"), "player", 403)
    call("POST", url, dict(body, hosts=[]), "player", 422)
    game = start(call, call("GET", "/quiz/example"), testing=True)
    call("POST", url, body, "player", 409)
    assert call("GET", "/quiz/access") == closed
    call("POST", game + "/control", dict(action="cancel", version=1))
    permissions(call, testers=both)
    call("POST", url, body, "player", 403)
    permissions(call, hosts=both)
    call("POST", url, body, "player", 404)
    permissions(call, "hidden", testers=both, hosts=both)
    call("POST", url, body, "player", 404)
    closed = permissions(call, testers=both, hosts=both)
    call("POST", url, body, "player", 409)
    body["version"] = closed["version"]
    assert call("POST", url, body, "player") == dict(mode="public", version=body["version"] + 1)
    call("POST", url, body, "player", 403)
    assert call("GET", "/quiz/access") == dict(closed, mode="public", version=body["version"] + 1)
    assert "publish_version" not in call("GET", "/me", role="player")["quiz"]
    call("PUT", "/quiz/access", closed, "player", 403)


def test_quiz_manager_controls_roles_and_private_opening_but_not_club(env, call):
    cfg, factory, _, tokens, ids = env
    cfg.quiz_manager_id = 102
    with factory() as conn, conn.begin():
        staff = Player(alias="Оператор", telegram_id=103, admin_access=True)
        conn.add(staff)
        conn.flush()
        tokens["staff"] = create_session(conn, cfg, staff)
        both = [ids["player"], staff.id]
    template, _ = opening_template(env, call)
    call("GET", "/quiz/access", role="player", expected=404)
    own = [ids["player"]]
    state = permissions(call, testers=own, hosts=own)
    me = call("GET", "/me", role="player")
    assert me["quiz"]["manager"] and not me["is_owner"] and not me["is_admin"]
    call("GET", "/administrators", role="player", expected=403)
    call("GET", "/template", role="player", expected=403)
    assert call("GET", "/quiz/access", role="player") == dict(state, owner_player_id=ids["admin"])
    put = dict(state, hosts=both, testers=both)
    call("PUT", "/quiz/access", dict(put, hosts=[]), "player", 403)
    call("PUT", "/quiz/access", dict(put, testers=both + [ids["admin"]]), "player", 400)
    state = call("PUT", "/quiz/access", put, "player")
    assert state["hosts"] == state["testers"] == both
    call("GET", "/quiz/access", role="staff", expected=403)
    call("POST", "/quiz/openings", template, role="staff", expected=403)
    game = call("POST", "/quiz/openings", template, "player", 201)
    url = f"/quiz/games/{game['id']}"
    assert call("GET", "/quiz/games", role="staff") == []
    call("GET", url + "?display=board", role="staff", expected=404)
    call("PUT", "/quiz/access", dict(state, mode="public"), "player", 409)
    call("POST", url + "/control", dict(action="register", version=1), "player", 409)
    call("POST", url + "/control", dict(action="next_slide", version=1), "player")
    assert call("GET", url + "?display=board", role="player")["index"] == 1
    assert call("GET", "/quiz/access") == state
    call("POST", url + "/control", dict(action="register", version=2), "player")
    assert call("GET", url, role="staff")["phase"] == "lobby"
    assert call("GET", "/quiz/access") == dict(state, mode="public", version=state["version"] + 1)
    call("POST", url + "/control", dict(action="cancel", version=3), "player")
    state = call("GET", "/quiz/access")
    state = call("PUT", "/quiz/access", dict(state, mode="hidden"), "player")
    assert "quiz" not in call("GET", "/me", role="staff")
    game = call("POST", "/quiz/openings", template, "player", 201)
    url = f"/quiz/games/{game['id']}"
    permissions(call, "hidden", testers=both, hosts=[])
    call("GET", url, role="player", expected=404)
    call("POST", url + "/control", dict(action="next_slide", version=1), "player", 404)
    call("POST", url + "/control", dict(action="cancel", version=1))
    permissions(call, testers=both, hosts=[])
    call("GET", "/quiz/access", role="player", expected=403)
    permissions(call, testers=both, hosts=both)
    call("PUT", "/quiz/access", dict(call("GET", "/quiz/access"), mode="public"), "player")
    assert call("GET", "/quiz/access")["mode"] == "public"
    call("GET", "/administrators", role="player", expected=403)
