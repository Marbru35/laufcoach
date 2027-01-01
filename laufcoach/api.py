"""Lokale Web-API und Auslieferung der Oberfläche."""

from collections import OrderedDict
from datetime import date, timedelta
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from garminconnect import GarminConnectAuthenticationError, GarminConnectTooManyRequestsError
from pydantic import BaseModel, Field

from . import coach, config, weather
from .db import Database
from .demo import DemoGarmin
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
        self.demo = db

    def settings(self) -> dict:
        return {**config.DEFAULT_SETTINGS, **self.active.get("settings", {})}

    def coach(self) -> dict:
        db, settings, today = self.active, self.settings(), date.today()
        key = (str(db.path), db.get("last_sync"), str(sorted(settings.items(), key=str)), today)
        if key not in self._cache:
            since = (today - timedelta(config.DAILY_HISTORY_DAYS)).isoformat()
            result = coach.build(db.activities(since), db.details(since), db.daily(since), settings, db.get("profile", {}), today)
            self._cache[key] = result
            while len(self._cache) > 2:
                self._cache.popitem(last=False)
        return self._cache[key]


def run_row(r: dict) -> dict:
    keys = ("id", "start", "type", "name", "distance", "duration", "speed", "avg_hr", "max_hr", "elevation",
            "cadence", "calories", "load", "label", "reliable")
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

    @app.get("/api/overview")
    def overview():
        c, db = state.coach(), state.active
        return {
            "today": date.today().isoformat(),
            "daily": db.daily((date.today() - timedelta(config.DAILY_HISTORY_DAYS)).isoformat()),
            "runs": [run_row(r) for r in c["runs"]],
            "readiness": c["readiness"], "next": c["next"], "load": c["load"],
            "upcoming": [d for d in c["plan"]["days"] if d["workout"]] if c["plan"] else [],
        }

    @app.get("/api/coach")
    def get_coach():
        c = state.coach()
        return {**{k: v for k, v in c.items() if k != "runs"}, "run_count": len(c["runs"])}

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: int):
        c = state.coach()
        run = next((r for r in c["runs"] if r["id"] == run_id), None)
        if run is None:
            raise HTTPException(404, "Diesen Lauf gibt es nicht (mehr).")
        detail = state.active.details(run["start"]).get(run_id) or {"laps": [], "stream": None}
        return {**run_row(run), **detail, "intervals": run["intervals"], "efforts": run["efforts"],
                "zones": [run[f"z{i}"] for i in range(1, 6)]}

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
