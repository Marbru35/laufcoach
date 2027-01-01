"""Lokale Web-API und Auslieferung der Oberfläche."""

from collections import OrderedDict
from datetime import date, timedelta
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from garminconnect import GarminConnectAuthenticationError, GarminConnectTooManyRequestsError
from pydantic import BaseModel, Field

from . import analysis, coach, config, goal, review, shoes, weather
from .db import Database
from .demo import DemoGarmin, add_entries
from .garmin import Service, Sync

STATIC = Path(__file__).parent / "static"


class Login(BaseModel):
    email: str = Field(min_length=3)
    password: str = Field(min_length=1)


class Code(BaseModel):
    code: str = Field(pattern=r"^\s*\d{4,8}\s*$")


class Demo(BaseModel):
    on: bool


class Settings(BaseModel):
    hr_max: int | None = Field(default=None, ge=120, le=230)
    runs_per_week: int | None = Field(default=None, ge=1, le=6)
    long_run_day: int = Field(default=6, ge=0, le=6)


class Place(BaseModel):
    name: str = Field(max_length=80)


class Goal(BaseModel):
    race: Literal["5", "10", "21", "42"]
    date: date
    seconds: int | None = Field(default=None, ge=600, le=8 * 3600)


class Wish(BaseModel):
    """Was an einem Tag stattfinden soll: eine Einheit, ``off`` für frei halten, ``None`` für automatisch."""
    wish: Literal["off", "4x4", "threshold", "race", "long", "easy"] | None
    instead_of: date | None = None


class Note(BaseModel):
    effort: int | None = Field(default=None, ge=1, le=4)
    text: str = Field(default="", max_length=500)
    shoe: int | None = None


class Shoe(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    since: date
    start_km: float = Field(default=0, ge=0, le=5000)
    limit_km: float = Field(default=700, ge=100, le=5000)
    until: date | None = None


class State:
    def __init__(self):
        self.db = Database(config.DATA_DIR / "laufcoach.db")
        self.service = Service(self.db)
        self.demo: Database | None = None
        self._cache: OrderedDict = OrderedDict()

    @property
    def active(self) -> Database:
        return self.demo or self.db

    def start_demo(self):
        path = config.DATA_DIR / "beispiel.db"
        path.unlink(missing_ok=True)
        db = Database(path)
        Sync(DemoGarmin(date.today()), db, pause=0).run(date.today())
        add_entries(db, date.today(), config.DEFAULT_SETTINGS)
        self.demo = db

    def settings(self) -> dict:
        return {**config.DEFAULT_SETTINGS, **self.active.get("settings", {})}

    def coach(self) -> dict:
        db, settings, today = self.active, self.settings(), date.today()
        own = {"goal": db.get("goal"), "notes": db.notes(), "wishes": {d: w for d, w in (db.get("wishes") or {}).items() if d >= today.isoformat()}}
        key = (str(db.path), db.get("last_sync"), str(sorted(settings.items(), key=str)), str(own), today)
        if key not in self._cache:
            since = (today - timedelta(config.DAILY_HISTORY_DAYS)).isoformat()
            result = coach.build(db.activities(since), db.details(since), db.daily(since), settings, db.get("profile", {}), today, **own)
            remember_plan(db, result)
            self._cache[key] = result
            while len(self._cache) > 2:
                self._cache.popitem(last=False)
        return self._cache[key]


def remember_plan(db: Database, result: dict):
    """Festhalten, was geplant war. Nach dem Lauf bleibt der Stand von davor stehen."""
    if result["plan"]:
        ran = {r["start"][:10] for r in result["runs"]}
        db.save_plans({d["date"]: d["workout"] for d in result["plan"]["days"] if d["date"] not in ran})


def run_row(r: dict) -> dict:
    keys = ("id", "start", "type", "name", "distance", "duration", "speed", "avg_hr", "max_hr", "elevation",
            "cadence", "calories", "load", "label", "reliable", "effort")
    return {k: r[k] for k in keys}


class FreshFiles(StaticFiles):
    """Lässt den Browser nachfragen, ob sich etwas geändert hat, damit nach einem Update nichts Altes bleibt."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


class OnlyFrom:
    """Lässt nur Verbindungen von einer Adresse zu. Laufcoach selbst hat keine Anmeldung."""

    def __init__(self, app, address: str):
        self.app, self.address = app, address

    async def __call__(self, scope, receive, send):
        if scope["type"] != "lifespan" and (scope.get("client") or ("",))[0] != self.address:
            return await PlainTextResponse("Nur über Home Assistant erreichbar.", 403)(scope, receive, send)
        await self.app(scope, receive, send)


def create_app(start_sync: bool = True) -> FastAPI:
    app = FastAPI(title="Laufcoach", docs_url=None, redoc_url=None, openapi_url=None)
    if config.PROXY:
        app.add_middleware(OnlyFrom, address=config.PROXY)
    else:
        # Nur Aufrufe über localhost zulassen, damit fremde Webseiten nicht an die Daten kommen
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])
    state = State()
    app.state.laufcoach = state
    if start_sync:
        state.service.start()
        state.service.request_sync()

    @app.get("/api/status")
    def status():
        s, db = state.service, state.active
        account = state.db.get("account") or {}
        return {
            "logged_in": s.logged_in, "demo": state.demo is not None, "name": account.get("name"),
            "syncing": s.syncing, "progress": s.progress, "error": s.error, "blocked_until": s.blocked_until(),
            "last_sync": db.get("last_sync"), "failed_sources": db.get("failed_sources", []),
            "has_data": bool(db.get("last_sync")),
        }

    def garmin_call(fn):
        try:
            return fn()
        except GarminConnectTooManyRequestsError:
            raise HTTPException(429, "Garmin blockt gerade weitere Anmeldungen. Warte ein paar Stunden und versuche es dann erneut.") from None
        except GarminConnectAuthenticationError:
            raise HTTPException(401, "Garmin hat die Anmeldung abgelehnt. Prüfe E-Mail, Passwort oder Code.") from None
        except Exception:  # noqa: BLE001
            raise HTTPException(502, "Garmin Connect ist gerade nicht erreichbar. Prüfe deine Internetverbindung und versuche es erneut.") from None

    @app.post("/api/login")
    def login(body: Login):
        result = garmin_call(lambda: state.service.login(body.email.strip(), body.password))
        if result == "ok":
            state.demo = None
        return {"result": result}

    @app.post("/api/mfa")
    def mfa(body: Code):
        garmin_call(lambda: state.service.submit_mfa(body.code.strip()))
        state.demo = None
        return {"result": "ok"}

    @app.post("/api/logout")
    def logout():
        state.service.logout()
        return {"result": "ok"}

    @app.post("/api/sync")
    def sync():
        if not state.service.logged_in:
            raise HTTPException(409, "Nicht mit Garmin verbunden.")
        state.service.request_sync()
        return {"result": "ok"}

    @app.post("/api/demo")
    def demo(body: Demo):
        if body.on:
            state.start_demo()
        else:
            state.demo = None
        return {"result": "ok"}

    def judge(run: dict, runs: list[dict]) -> dict | None:
        plan = review.find_plan(run, runs, state.active.plans())
        return review.review(run, plan) if plan else None

    def last_run(c: dict) -> dict | None:
        """Der letzte Lauf, solange er frisch ist und es dazu etwas zu sagen oder zu fragen gibt."""
        run = c["runs"][-1] if c["runs"] else None
        if not run or not 0 <= analysis.days_ago(run["start"], date.today()) <= 2:
            return None
        verdict = judge(run, c["runs"])
        records = [t["name"] for t in c["bests"]["times"] if t["id"] == run["id"] and t["before"]]
        return {**run_row(run), "review": verdict, "records": records} if verdict or records or not run["effort"] else None

    @app.get("/api/overview")
    def overview():
        c, db = state.coach(), state.active
        return {
            "today": date.today().isoformat(),
            "daily": db.daily((date.today() - timedelta(config.DAILY_HISTORY_DAYS)).isoformat()),
            "runs": [run_row(r) for r in c["runs"]],
            "last": last_run(c), "goal": c["goal"],
            "readiness": c["readiness"], "next": c["next"], "load": c["load"],
            "upcoming": [d for d in c["plan"]["days"] if d["workout"]] if c["plan"] else [],
        }

    @app.get("/api/coach")
    def get_coach():
        c = state.coach()
        return {**{k: v for k, v in c.items() if k != "runs"}, "run_count": len(c["runs"])}

    @app.get("/api/log")
    def log():
        c, db = state.coach(), state.active
        return {
            "today": date.today().isoformat(), "runs": [run_row(r) for r in c["runs"]], "bests": c["bests"],
            "upcoming": [d for d in c["plan"]["days"] if d["workout"]] if c["plan"] else [],
            "shoes": list_shoes(db),
        }

    def list_shoes(db: Database) -> list[dict]:
        return shoes.with_km(db.get("shoes") or [], [a for a in db.activities() if analysis.is_run(a)], db.notes())

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: int):
        c = state.coach()
        run = next((r for r in c["runs"] if r["id"] == run_id), None)
        if run is None:
            raise HTTPException(404, "Diesen Lauf gibt es nicht (mehr).")
        detail = state.active.details(run["start"]).get(run_id) or {"laps": [], "stream": None}
        db = state.active
        pairs, notes = db.get("shoes") or [], db.notes()
        own = {"review": judge(run, c["runs"]), "note": notes.get(run_id, {}).get("text") or "", "shoe": shoes.shoe_of(run, pairs, notes),
               "shoes": [{"id": s["id"], "name": s["name"]} for s in pairs],
               "records": [t["name"] for t in c["bests"]["times"] if t["id"] == run_id]}
        return {**run_row(run), **detail, **own, "intervals": run["intervals"], "efforts": run["efforts"],
                "zones": [run[f"z{i}"] for i in range(1, 6)]}

    @app.put("/api/runs/{run_id}/note")
    def put_note(run_id: int, body: Note):
        db = state.active
        run = next((a for a in db.activities() if a["id"] == run_id), None)
        if run is None:
            raise HTTPException(404, "Diesen Lauf gibt es nicht (mehr).")
        note = {"effort": None, "text": "", "shoe": None, **db.notes().get(run_id, {}), **body.model_dump(exclude_unset=True)}
        # Nur eine Abweichung merken, damit ein neues Paar die übrigen Läufe weiter übernimmt
        shoe = None if note["shoe"] == shoes.usual_shoe(run["start"], db.get("shoes") or []) else note["shoe"]
        db.save_note(run_id, note["effort"], (note["text"] or "").strip(), shoe)
        return {"result": "ok"}

    @app.get("/api/goal")
    def get_goal():
        return {"goal": state.active.get("goal"), "races": [{"key": k, "name": r["name"]} for k, r in goal.RACES.items()]}

    @app.put("/api/goal")
    def put_goal(body: Goal):
        if body.date < date.today():
            raise HTTPException(422, "Der Tag liegt in der Vergangenheit.")
        old = state.active.get("goal") or {}
        same = old.get("race") == body.race and old.get("date") == body.date.isoformat()
        state.active.set("goal", {**body.model_dump(mode="json"), "set": old["set"] if same else date.today().isoformat()})
        return get_goal()

    @app.delete("/api/goal")
    def delete_goal():
        state.active.set("goal", None)
        return get_goal()

    @app.put("/api/plan/{day}")
    def put_wish(day: date, body: Wish):
        if not 0 <= (day - date.today()).days <= 6:
            raise HTTPException(422, "Verschieben geht nur innerhalb der nächsten 7 Tage.")
        wishes = {d: w for d, w in (state.active.get("wishes") or {}).items() if d >= date.today().isoformat()}
        if body.instead_of:
            wishes.pop(body.instead_of.isoformat(), None)
        if body.wish:
            wishes[day.isoformat()] = body.wish
        else:
            wishes.pop(day.isoformat(), None)
        state.active.set("wishes", wishes)
        return {"result": "ok"}

    @app.post("/api/shoes")
    def add_shoe(body: Shoe):
        db = state.active
        pairs = db.get("shoes") or []
        db.set("shoes", [*pairs, {"id": max((s["id"] for s in pairs), default=0) + 1, **body.model_dump(mode="json")}])
        return list_shoes(db)

    @app.put("/api/shoes/{shoe_id}")
    def put_shoe(shoe_id: int, body: Shoe):
        db = state.active
        db.set("shoes", [{"id": shoe_id, **body.model_dump(mode="json")} if s["id"] == shoe_id else s for s in db.get("shoes") or []])
        return list_shoes(db)

    @app.delete("/api/shoes/{shoe_id}")
    def delete_shoe(shoe_id: int):
        db = state.active
        db.set("shoes", [s for s in db.get("shoes") or [] if s["id"] != shoe_id])
        return list_shoes(db)

    def reach_weather(fn):
        try:
            return fn()
        except weather.NotFound:
            raise HTTPException(404, "Diesen Ort kennt der Wetterdienst nicht.") from None
        except (OSError, ValueError, KeyError):
            raise HTTPException(502, "Wetter gerade nicht erreichbar.") from None

    @app.get("/api/place")
    def get_place():
        return {"place": state.active.get("place"), "suggestion": weather.suggest_place(state.coach()["runs"])}

    @app.put("/api/place")
    def put_place(body: Place):
        place = reach_weather(lambda: weather.find_place(body.name)) if body.name.strip() else None
        state.active.set("place", place)
        return get_place()

    @app.get("/api/weather/{day}")
    def get_weather(day: date):
        place, runs = state.active.get("place"), state.coach()["runs"]
        if not place:
            return {"place": None, "suggestion": weather.suggest_place(runs)}
        return {"place": place, "parts": reach_weather(lambda: weather.for_day(place, day)), "usual": weather.PARTS[weather.usual_part(runs, day)][0]}

    @app.get("/api/settings")
    def get_settings():
        return state.settings()

    @app.put("/api/settings")
    def put_settings(body: Settings):
        state.active.set("settings", body.model_dump())
        return state.settings()

    @app.get("/")
    def index():
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    app.mount("/static", FreshFiles(directory=STATIC), name="static")
    return app
