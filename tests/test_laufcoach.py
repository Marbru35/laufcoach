import re
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient
from garminconnect import (
    GarminConnectAuthenticationError,
    GarminConnectConnectionError,
    GarminConnectTooManyRequestsError,
)

from laufcoach import analysis, api, coach, config, garmin, physiology, review, shoes, weather
from laufcoach.db import Database
from laufcoach.demo import DemoGarmin
from laufcoach.garmin import Service, Sync

TODAY = date(2026, 12, 27)


@pytest.fixture(scope="module")
def demo_db(tmp_path_factory):
    db = Database(tmp_path_factory.mktemp("db") / "t.db")
    Sync(DemoGarmin(TODAY), db, pause=0).run(TODAY)
    return db


def build(db, today=TODAY, settings=None):
    s = {**config.DEFAULT_SETTINGS, **(settings or {})}
    return coach.build(db.activities(), db.details(), db.daily(), s, db.get("profile", {}), today)


# --- Formeln gegen die veröffentlichten VDOT-Tabellen ---

@pytest.mark.parametrize("vdot,meters,expected", [(50, 5000, 19 * 60 + 57), (40, 10000, 50 * 60 + 3), (60, 21097.5, 78 * 60 + 9)])
def test_race_times_match_daniels_tables(vdot, meters, expected):
    assert physiology.race_time(vdot, meters) == pytest.approx(expected, rel=0.012)


def test_speed_and_vo2_are_inverse():
    assert physiology.vo2_at(physiology.speed_at_vo2(48)) == pytest.approx(48)


# --- Intervall-Erkennung ---

def make_stream(parts):
    v = [s for seconds, s in parts for _ in range(seconds // 5)]
    return {"v": v, "gap": None, "hr": [180 if x > 3.3 else 140 for x in v], "alt": [None] * len(v)}


PARTS_4X4 = [(900, 2.7), *[(240, 3.8), (180, 2.1)] * 4, (600, 2.6)]


def test_4x4_found_without_lap_info():
    found = analysis.find_intervals(make_stream(PARTS_4X4), [])
    assert found["is_4x4"] and len(found["reps"]) == 4
    assert found["speed"] == pytest.approx(3.8, rel=0.03)


def test_steady_run_is_not_an_interval_session():
    assert analysis.find_intervals(make_stream([(3600, 2.8)]), []) is None


def test_short_intervals_are_not_4x4():
    found = analysis.find_intervals(make_stream([(900, 2.6), *[(60, 4.4), (60, 2.0)] * 10, (600, 2.6)]), [])
    assert found and not found["is_4x4"]


# --- Tempo-Anpassung ---

def session(share, speeds=(3.7,) * 4, hr_max=190):
    reps = [{"seconds": 240, "speed": s, "hr": 170, "hr_peak": share * hr_max} for s in speeds]
    n = len(speeds) // 2
    fade = 1 - sum(speeds[-n:]) / sum(speeds[:n])
    return {"intervals": {"reps": reps, "speed": sum(speeds) / len(speeds), "fade": fade}}


def test_too_easy_gets_faster_too_hard_gets_slower():
    assert coach.adjust_4x4(session(0.88), 190)["change"] > 0.03
    assert coach.adjust_4x4(session(0.98), 190)["change"] < -0.03
    assert abs(coach.adjust_4x4(session(0.93), 190)["change"]) <= 0.005


def test_fading_never_leads_to_a_faster_target():
    assert coach.adjust_4x4(session(0.88, (4.0, 3.9, 3.6, 3.5)), 190)["change"] < 0


# --- Gesamtablauf mit Beispieldaten ---

def test_demo_recommendation_is_close_to_true_ability(demo_db):
    c = build(demo_db)
    true_speed = DemoGarmin(TODAY).fitness(TODAY) * physiology.SHARE_4X4
    assert c["intervals"]["speed"] == pytest.approx(true_speed, rel=0.03)
    assert c["intervals"]["pace_fast"] < c["intervals"]["pace"] < c["intervals"]["pace_slow"]
    paces = [z["pace_slow"] for z in c["zones"]]
    assert paces == sorted(paces, reverse=True)


@pytest.mark.parametrize("offset", range(0, 60, 4))
@pytest.mark.parametrize("runs_per_week", [2, 3, 5])
def test_plan_spaces_hard_sessions(demo_db, offset, runs_per_week):
    today = TODAY - timedelta(offset)
    db = demo_db
    until = today.isoformat() + " 99"
    c = coach.build([a for a in db.activities() if a["start"] < until], db.details(),
                    [d for d in db.daily() if d["date"] <= today.isoformat()],
                    {**config.DEFAULT_SETTINGS, "runs_per_week": runs_per_week}, db.get("profile"), today)
    days = c["plan"]["days"]
    assert sum(bool(d["workout"]) for d in days) == runs_per_week
    hard = [i for i, d in enumerate(days) if d["workout"] and d["workout"]["kind"] in ("4x4", "threshold")]
    assert all(b - a >= 2 for a, b in zip(hard, hard[1:]))
    since = c["readiness"]["days_since_hard"]
    if since is not None and hard:
        assert hard[0] + since >= 2
    if c["readiness"]["level"] != "green":
        assert 0 not in hard


@pytest.mark.parametrize("km,minutes,label", [(9.9, 65, "easy"), (10.5, 59, "easy"), (10, 60, "long"), (16, 100, "long")])
def test_long_run_needs_ten_km_and_one_hour(km, minutes, label):
    def run(distance, duration):
        return {"start": "2026-12-20 09:00:00", "distance": distance * 1000, "duration": duration * 60, "avg_hr": 140,
                "intervals": None, "efforts": []}
    long = run(km, minutes)
    # 8,4 km sind eine übliche 4x4-Einheit samt Ein- und Auslaufen
    assert analysis.label_run(long, [run(8.4, 50), run(8.4, 50), run(5, 32), long], 190) == label


@pytest.mark.parametrize("share", [0.3, 0.6, 1])
@pytest.mark.parametrize("runs_per_week", [3, 5])
def test_planned_long_run_has_ten_km_and_one_hour(demo_db, share, runs_per_week):
    runs = [{**a, "distance": a["distance"] * share, "duration": a["duration"] * share} for a in demo_db.activities()]
    c = coach.build(runs, demo_db.details(), demo_db.daily(), {**config.DEFAULT_SETTINGS, "runs_per_week": runs_per_week},
                    demo_db.get("profile"), TODAY)
    long = [d["workout"] for d in c["plan"]["days"] if d["workout"] and d["workout"]["kind"] == "long"]
    assert len(long) == 1
    assert long[0]["km"] > 10 and long[0]["km"] * long[0]["steps"][0]["pace"][1] >= 3600
    if share != 0.6:  # dazwischen hängt es von der Zahl der Läufe ab
        assert ("langen Lauf" in c["plan"]["note"]) == (share == 0.3)


@pytest.mark.parametrize("offset", range(0, 21, 2))
def test_three_runs_are_4x4_long_and_easy_with_rest_between(demo_db, offset):
    today = TODAY - timedelta(offset)
    until = today.isoformat() + " 99"
    c = coach.build([a for a in demo_db.activities() if a["start"] < until], demo_db.details(),
                    [d for d in demo_db.daily() if d["date"] <= today.isoformat()], config.DEFAULT_SETTINGS, demo_db.get("profile"), today)
    plan = {i: d["workout"] for i, d in enumerate(c["plan"]["days"]) if d["workout"]}
    assert sorted(w["kind"] for w in plan.values()) == ["4x4", "easy", "long"]
    assert all(b - a >= 2 for a, b in zip(list(plan), list(plan)[1:]))
    for w in plan.values():
        assert w["tips"] and w["aim"]
        if "profile" in w:
            assert sum(minutes for _, minutes in w["profile"]) == w["minutes"]


def test_long_run_far_beyond_recent_distance_carries_a_warning(demo_db):
    def tips(share):
        runs = [{**a, "distance": a["distance"] * share, "duration": a["duration"] * share} for a in demo_db.activities()]
        c = coach.build(runs, demo_db.details(), demo_db.daily(), config.DEFAULT_SETTINGS, demo_db.get("profile"), TODAY)
        return next(d["workout"]["tips"] for d in c["plan"]["days"] if d["workout"] and d["workout"]["kind"] == "long")
    assert "Weiter als zuletzt" in tips(0.5)[0]
    assert "Weiter als zuletzt" not in tips(1)[0]


def test_bad_night_turns_signal_away_from_green(demo_db):
    daily = [dict(d) for d in demo_db.daily()]
    daily[-1].update(rhr=62, hrv=35, sleep_s=4 * 3600, sleep_score=38, readiness=12)
    c = coach.build(demo_db.activities(), demo_db.details(), daily, config.DEFAULT_SETTINGS, demo_db.get("profile"), TODAY)
    assert c["readiness"]["level"] == "red"
    assert c["plan"]["days"][0]["workout"] is None


def test_empty_account_gives_no_recommendation(tmp_path):
    c = build(Database(tmp_path / "leer.db"))
    assert c["intervals"] is None and c["next"] is None


def test_only_vo2max_and_age_still_give_a_careful_estimate(tmp_path):
    db = Database(tmp_path / "neu.db")
    db.upsert_daily({TODAY.isoformat(): {"vo2max": 45}})
    db.set("profile", {"birth_date": "1994-05-12"})
    c = build(db)
    assert c["intervals"]["confidence"] == "niedrig"
    assert c["next"]


# --- Abruf ---

def test_one_broken_source_does_not_stop_the_sync(tmp_path):
    api = DemoGarmin(TODAY)
    api.get_hrv_data_range = lambda a, b: (_ for _ in ()).throw(KeyError("geändert"))
    db = Database(tmp_path / "t.db")
    Sync(api, db, pause=0).run(TODAY)
    assert db.get("failed_sources") == ["HRV"]
    assert db.daily()[-1]["rhr"] and db.activities()


def without_bulk(api):
    """Garmin-Konto, bei dem der Sammelabruf leer bleibt, ohne einen Fehler zu melden."""
    every = {s["calendarDate"]: s for s in api.get_daily_summaries("2000-01-01", "2100-01-01")["data"]}
    asked = []
    api.get_daily_summaries = lambda a, b: {}
    api.get_user_summary = lambda day: asked.append(day) or every[day]
    api.get_daily_steps = lambda a, b: [{"calendarDate": d, "totalSteps": s["totalSteps"], "stepGoal": 8000} for d, s in every.items() if a <= d <= b]
    return asked


def test_steps_and_resting_pulse_arrive_when_the_bulk_request_is_empty(tmp_path):
    api, db = DemoGarmin(TODAY), Database(tmp_path / "t.db")
    full = api.get_daily_summaries
    api.get_daily_summaries = lambda a, b: {}
    api.get_user_summary = lambda day: {}
    api.get_daily_steps = lambda a, b: []
    Sync(api, db, pause=0).run(TODAY - timedelta(1))  # bisheriger Stand: nichts davon vorhanden
    assert not any(d["steps"] or d["rhr"] for d in db.daily())
    db.set("last_sync", (TODAY - timedelta(1)).isoformat())

    api.get_daily_summaries = full
    asked = without_bulk(api)
    Sync(api, db, pause=0).run(TODAY)
    assert sum(d["steps"] is not None for d in db.daily()) > 300
    assert sum(d["rhr"] is not None for d in db.daily()) == 42 and db.daily()[-1]["step_goal"] == 8000
    asked.clear()
    db.set("last_sync", TODAY.isoformat())
    Sync(api, db, pause=0).run(TODAY)
    assert len(asked) <= 5  # danach nur noch die letzten Tage


def test_locked_daily_values_do_not_log_out(tmp_path):
    api, db = DemoGarmin(TODAY), Database(tmp_path / "t.db")
    without_bulk(api)

    def locked(day):
        raise GarminConnectAuthenticationError("Authentication error")
    api.get_user_summary = locked
    Sync(api, db, pause=0).run(TODAY)
    assert db.get("failed_sources") == ["Tageswerte"] and db.daily()[-1]["steps"]


def test_second_sync_is_incremental_and_drops_deleted_activities(tmp_path):
    api, db = DemoGarmin(TODAY), Database(tmp_path / "t.db")
    Sync(api, db, pause=0).run(TODAY)
    db.set("last_sync", TODAY.isoformat())
    before = len(db.activities())
    api.runs.pop(max(api.runs))
    fetched = []
    original = api.get_activity_details
    api.get_activity_details = lambda *a: fetched.append(a) or original(*a)
    Sync(api, db, pause=0).run(TODAY)
    assert len(db.activities()) == before - 1
    assert fetched == []


def test_rate_limit_pauses_and_expired_login_is_reported(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "TOKEN_DIR", tmp_path / "token")
    service = Service(Database(tmp_path / "t.db"))
    service.db.set("account", {"name": "x"})

    class Broken:
        error = GarminConnectTooManyRequestsError("429")

        def get_user_profile(self):
            raise self.error

    service.api = Broken()
    service.sync_now()
    assert service.error == "rate_limit" and service.blocked_until()
    Broken.error = GarminConnectAuthenticationError("401")
    service.sync_now()
    assert service.error == "login_expired" and not service.logged_in


def service_with_token(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "TOKEN_DIR", tmp_path / "token")
    service = Service(Database(tmp_path / "t.db"))
    service.db.set("account", {"name": "x"})
    return service


def test_offline_keeps_login_and_does_not_count_as_sync(tmp_path, monkeypatch):
    service = service_with_token(tmp_path, monkeypatch)

    class Offline:
        def __getattr__(self, name):
            def fail(*a):
                raise GarminConnectConnectionError("kein Netz")
            return fail

    service.api = Offline()
    service.sync_now()
    assert service.error == "offline" and service.logged_in
    assert service.db.get("last_sync") is None


def test_missing_token_asks_for_new_login(tmp_path, monkeypatch):
    service = service_with_token(tmp_path, monkeypatch)
    service.sync_now()
    assert service.error == "login_expired" and not service.logged_in


def test_gap_of_a_failed_source_is_filled_the_next_day(tmp_path):
    api, db = DemoGarmin(TODAY), Database(tmp_path / "t.db")
    original = api.get_hrv_data_range
    api.get_hrv_data_range = lambda a, b: (_ for _ in ()).throw(GarminConnectConnectionError("500"))
    Sync(api, db, pause=0).run(TODAY - timedelta(1))
    db.set("last_sync", (TODAY - timedelta(1)).isoformat())
    api.get_hrv_data_range = original
    Sync(api, db, pause=0).run(TODAY)
    assert sum(d["hrv"] is not None for d in db.daily()) > 300
    assert db.get("gap") is None


@pytest.mark.parametrize("mfa", [False, True])
def test_login_stores_token_but_never_the_password(tmp_path, monkeypatch, mfa):
    monkeypatch.setattr(config, "TOKEN_DIR", tmp_path / "token")
    service = Service(Database(tmp_path / "t.db"))

    def fake_login(self, tokenstore=None):
        if mfa:
            return "needs_mfa", {"s": 1}
        self.client.di_token, self.client.di_refresh_token, self.client.di_client_id = "aaa", "bbb", "ccc"
        return None, None

    def fake_resume(self, state, code):
        assert state == {"s": 1} and code == "123456"
        self.client.di_token, self.client.di_refresh_token, self.client.di_client_id = "aaa", "bbb", "ccc"

    monkeypatch.setattr(garmin.Garmin, "login", fake_login)
    monkeypatch.setattr(garmin.Garmin, "resume_login", fake_resume)
    assert service.login("a@example.com", "geheim-123") == ("mfa" if mfa else "ok")
    if mfa:
        assert not service.logged_in
        service.submit_mfa("123456")
    assert service.logged_in and service._restore().client.di_refresh_token == "bbb"
    for file in tmp_path.rglob("*"):
        if file.is_file():
            assert b"geheim-123" not in file.read_bytes()
            assert file.stat().st_mode & 0o077 == 0
    service.logout()
    assert not config.TOKEN_DIR.exists()


# --- API ---

def test_api(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client = TestClient(api.create_app(start_sync=False))
    assert client.get("/api/status").json()["has_data"] is False
    assert client.get("/api/coach").json()["intervals"] is None
    assert client.post("/api/sync").status_code == 409
    assert client.post("/api/demo", json={"on": True}).status_code == 200
    data = client.get("/api/overview").json()
    assert data["runs"] and data["next"]
    assert client.get(f"/api/runs/{data['runs'][-1]['id']}").json()["stream"]
    assert client.get("/api/runs/1").status_code == 404
    client.put("/api/settings", json={"hr_max": 200})
    assert client.get("/api/coach").json()["hr_max"]["value"] == 200
    assert client.put("/api/settings", json={"hr_max": 20}).status_code == 422
    assert client.get("/api/overview", headers={"host": "boese.example"}).status_code == 400


# --- Geplant gegen gelaufen ---

def planned(kind="easy", km=8.0):
    w = {"kind": kind, "title": kind, "km": km, "steps": [{"name": "x", "amount": "", "pace": [390, 340], "hr": [124, 149]}]}
    if kind == "4x4":
        w.update(reps="4 x 4 min", steps=[w["steps"][0], {"name": "4 x schnell", "amount": "4 min", "pace": [276, 268], "hr": [172, 181]}])
    return w


def ran(**k):
    return {"id": 1, "start": "2026-12-20 18:00:00", "distance": 8000, "speed": 1000 / 360, "avg_hr": 145, "reliable": True, "label": "easy", "intervals": None, **k}


def reps(n=4, speed=1000 / 272, peak=177, fade=0.0):
    return {"reps": [{"hr_peak": peak}] * n, "speed": speed, "fade": fade}


@pytest.mark.parametrize("run,plan,title", [
    (ran(), planned(), "Genau nach Plan"),
    (ran(avg_hr=160), planned(), "Puls zu hoch"),
    (ran(distance=5000), planned(), "Kürzer als geplant"),
    (ran(), planned("4x4"), "Anders als geplant"),
    (ran(label="4x4", intervals=reps()), planned("4x4"), "Genau nach Plan"),
    (ran(label="4x4", intervals=reps(n=3)), planned("4x4"), "3 von 4 geschafft"),
    (ran(label="4x4", intervals=reps(peak=186)), planned("4x4"), "Puls zu hoch"),
    (ran(label="4x4", intervals=reps(peak=160)), planned("4x4"), "Da geht noch mehr"),
])
def test_review_compares_run_with_plan(run, plan, title):
    assert review.review(run, plan)["title"] == title


def test_plan_is_found_on_neighbouring_day_of_same_kind():
    run = ran()
    assert review.find_plan(run, [run], {"2026-12-20": None, "2026-12-19": planned(), "2026-12-21": planned("4x4")})["kind"] == "easy"
    assert review.find_plan(run, [run], {"2026-12-16": planned()}) is None


# --- Ziel, Verschieben, Gefühl ---

def with_goal(db, days, race="21", seconds=6000, today=TODAY, **more):
    goal = {"race": race, "date": (today + timedelta(days)).isoformat(), "seconds": seconds, "set": today.isoformat()}
    return coach.build(db.activities(), db.details(), db.daily(), dict(config.DEFAULT_SETTINGS), db.get("profile", {}), today, goal=goal, **more)


def kinds(result):
    return [d["workout"] and d["workout"]["kind"] for d in result["plan"]["days"]]


def test_goal_brings_race_pace_taper_and_race_day(demo_db):
    far, near, taper = (with_goal(demo_db, n) for n in (100, 40, 12))
    assert "race" not in kinds(far) and {"race", "4x4"} & set(kinds(near))
    assert taper["plan"]["km"] < far["plan"]["km"]
    last = kinds(with_goal(demo_db, 4))
    assert last[4] == "event" and last[5:] == [None, None] and last[3] is None and "long" not in last
    assert with_goal(demo_db, 0)["plan"]["days"][0]["workout"]["kind"] == "event"
    assert with_goal(demo_db, -1)["goal"] is None


def test_race_pace_is_not_trained_far_beyond_ability(demo_db):
    goal = with_goal(demo_db, 40, seconds=4200)["goal"]
    assert goal["zone"]["pace_fast"] > 0.96 * goal["forecast"] * 1000 / goal["meters"] - 3


@pytest.mark.parametrize("offset", range(7))
def test_days_kept_free_and_moved_runs(demo_db, offset):
    today = TODAY + timedelta(offset)
    settings = dict(config.DEFAULT_SETTINGS)
    args = demo_db.activities(), demo_db.details(), demo_db.daily(), settings, {}, today
    day = lambda n: (today + timedelta(n)).isoformat()  # noqa: E731
    before = coach.build(*args)
    hard = next(n for n, k in enumerate(kinds(before)) if k == "4x4")
    free = coach.build(*args, wishes={day(hard): "off"})
    assert kinds(free)[hard] is None and sorted(filter(None, kinds(free))) == sorted(filter(None, kinds(before)))
    for n in range(1, 7):
        assert kinds(coach.build(*args, wishes={day(n): "4x4"}))[n] == "4x4"
    full = coach.build(*args, wishes={day(n): "off" for n in range(1, 7)})
    assert sum(k is not None for k in kinds(full)) <= 1


def test_hard_feeling_counts_as_hard_run(demo_db):
    run = demo_db.activities()[-1]
    today = date.fromisoformat(run["start"][:10]) + timedelta(1)
    args = demo_db.activities(), demo_db.details(), demo_db.daily(), dict(config.DEFAULT_SETTINGS), {}, today
    felt = coach.build(*args, notes={run["id"]: {"effort": 4}})
    assert felt["readiness"]["days_since_hard"] == 1
    assert any(f["key"] == "effort" for f in felt["readiness"]["factors"])


# --- Bestzeiten und Schuhe ---

def test_fastest_finds_best_stretch_inside_a_run():
    stream = make_stream([(600, 2.5), (400, 4.0), (600, 2.5)])
    assert analysis.fastest(stream, 1000) == pytest.approx(250, abs=1)
    assert analysis.fastest(stream, 50_000) is None


def test_shoes_count_runs_since_first_use():
    pairs = [{"id": 1, "since": "2026-01-01", "until": None, "start_km": 100}, {"id": 2, "since": "2026-06-01", "until": "2026-08-01", "start_km": 0}]
    runs = [{"id": n, "start": d, "distance": 10_000} for n, d in enumerate(("2025-12-31 08:00", "2026-02-01 08:00", "2026-07-01 08:00", "2026-07-02 08:00", "2026-09-01 08:00"))]
    km = {s["id"]: s["km"] for s in shoes.with_km(pairs, runs, {3: {"shoe": 1}})}
    assert km == {1: 130, 2: 10}


def test_own_entries_via_api(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client = TestClient(api.create_app(start_sync=False))
    client.post("/api/demo", json={"on": True})
    log = client.get("/api/log").json()
    run, today = log["runs"][-1], date.today()
    assert [t["name"] for t in log["bests"]["times"]][:2] == ["1 km", "5 km"]
    client.put(f"/api/runs/{run['id']}/note", json={"effort": 2})
    client.put(f"/api/runs/{run['id']}/note", json={"text": " Wind "})
    saved = client.get(f"/api/runs/{run['id']}").json()
    assert (saved["effort"], saved["note"]) == (2, "Wind")
    assert client.put(f"/api/runs/{run['id']}/note", json={"effort": 9}).status_code == 422
    assert client.put("/api/goal", json={"race": "10", "date": (today - timedelta(1)).isoformat()}).status_code == 422
    client.put("/api/goal", json={"race": "10", "date": (today + timedelta(30)).isoformat()})
    assert client.get("/api/coach").json()["goal"]["days"] == 30
    assert client.delete("/api/goal").json()["goal"] is None
    days = client.get("/api/coach").json()["plan"]["days"]
    d = next(x for x in days if x["workout"])
    client.put(f"/api/plan/{d['date']}", json={"wish": "off"})
    assert next(x for x in client.get("/api/coach").json()["plan"]["days"] if x["date"] == d["date"])["wish"] == "off"
    assert client.put(f"/api/plan/{today + timedelta(20)}", json={"wish": "off"}).status_code == 422
    shoe = client.post("/api/shoes", json={"name": "Neu", "since": today.isoformat()}).json()
    assert {"Neu"} <= {s["name"] for s in shoe}


def test_plan_of_the_day_stays_after_the_run(tmp_path):
    db = Database(tmp_path / "p.db")
    days = [{"date": "2026-12-20", "workout": planned()}, {"date": "2026-12-21", "workout": None}]
    api.remember_plan(db, {"plan": {"days": days}, "runs": []})
    api.remember_plan(db, {"plan": {"days": [{"date": "2026-12-20", "workout": None}]}, "runs": [{"start": "2026-12-20 18:00:00"}]})
    assert db.plans()["2026-12-20"]["kind"] == "easy"


# --- Wetter ---

def forecast(temp=3.0, feels=-1.0, rain=0.0, chance=10, code=3, wind=12.0, days=2):
    times = [f"2026-12-{27 + d}T{hour:02d}:00" for d in range(days) for hour in range(24)]
    n = len(times)
    return {"hourly": {"time": times, "temperature_2m": [temp] * n, "apparent_temperature": [feels] * n, "precipitation_probability": [chance] * n,
                       "precipitation": [rain] * n, "weather_code": [code] * n, "wind_speed_10m": [wind] * n},
            "daily": {"time": ["2026-12-27", "2026-12-28"], "sunrise": ["2026-12-27T08:20", "2026-12-28T08:20"],
                      "sunset": ["2026-12-27T16:25", "2026-12-28T16:25"]}}


def weather_on(monkeypatch, day=date(2026, 12, 28), **values):
    monkeypatch.setattr(weather, "_cache", {})
    monkeypatch.setattr(weather, "_get", lambda *a, **k: forecast(**values))
    return {p["name"]: p for p in weather.for_day({"lat": 1.0, "lon": 2.0}, day)}


def test_weather_tells_what_to_wear(monkeypatch):
    cold = weather_on(monkeypatch)
    assert list(cold) == ["Morgens", "Mittags", "Abends"]
    assert cold["Mittags"]["temp"] == 3 and "Handschuhe" in cold["Mittags"]["wear"]
    assert "Stirnlampe" in cold["Abends"]["wear"] and "Stirnlampe" not in cold["Mittags"]["wear"]
    icy = weather_on(monkeypatch, temp=0.5, rain=0.6, chance=90, code=73)["Mittags"]
    assert icy["sky"] == "snow" and icy["ice"] and "Regenjacke" in icy["wear"] and "Zwei Schichten" not in icy["wear"]
    hot = weather_on(monkeypatch, temp=27.0, feels=28.0, code=0)["Mittags"]
    assert hot["wear"] == ["Kurze Hose", "T-Shirt"] and "nach Puls" in hot["notes"][0]
    assert weather_on(monkeypatch, day=date(2027, 1, 20)) == {}


def test_place_is_suggested_but_only_sent_after_confirmation(tmp_path, monkeypatch):
    runs = [{"name": "Musterstadt Laufen"}] * 3 + [{"name": "Langer Lauf"}, {"name": None}]
    assert weather.suggest_place(runs) == "Musterstadt" and weather.suggest_place(runs[2:]) is None
    asked = []

    def get(host, path, **params):
        asked.append(path)
        if path == "forecast":
            return forecast()
        hits = [{"name": "Neustadt", "admin1": a, "country": "Deutschland", "latitude": 50.123, "longitude": 8.456} for a in ("Hessen", "Bayern")]
        return {"results": hits} if params["name"] == "Neustadt" else {}

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(weather, "_get", get)
    monkeypatch.setattr(weather, "_cache", {})
    client = TestClient(api.create_app(start_sync=False))
    assert client.get("/api/weather/2026-12-28").json() == {"place": None, "suggestion": None} and not asked
    assert client.put("/api/place", json={"name": "Nirgendwo"}).status_code == 404
    assert client.put("/api/place", json={"name": "Neustadt, Bayern"}).json()["place"]["region"] == "Bayern"
    assert len(client.get("/api/weather/2026-12-28").json()["parts"]) == 3
    monkeypatch.setattr(weather, "_cache", {})
    monkeypatch.setattr(weather, "_get", lambda *a, **k: (_ for _ in ()).throw(OSError("kein Netz")))
    assert client.get("/api/weather/2026-12-28").status_code == 502
    assert client.put("/api/place", json={"name": ""}).json()["place"] is None


def test_behind_home_assistant_only_the_proxy_gets_in(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "PROXY", "172.30.32.2")
    app = api.create_app(start_sync=False)
    inside = TestClient(app, client=("172.30.32.2", 5000), base_url="http://ha.example")
    assert inside.get("/api/status").status_code == 200 and inside.get("/").status_code == 200
    outside = TestClient(app, client=("172.30.33.7", 5000))
    assert outside.get("/api/status", headers={"x-forwarded-for": "172.30.32.2"}).status_code == 403
    assert outside.get("/").status_code == 403


def test_pages_use_relative_addresses():
    # Home Assistant liefert die Seite unter einem Unterpfad aus
    for name in ("index.html", "app.js", "util.js", "charts.js", "style.css"):
        text = (api.STATIC / name).read_text(encoding="utf-8")
        assert not re.search(r"""["'`(]/(static|api)/""", text), name
