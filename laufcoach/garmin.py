"""Anmeldung bei Garmin Connect und Abruf der Daten in die lokale Datenbank.

Garmin bietet Privatpersonen keine offizielle Schnittstelle. ``garminconnect`` nutzt dieselben
Adressen wie die Garmin-Webseite. Jede Datenquelle wird deshalb einzeln abgesichert: Ändert Garmin
eine davon, laufen die übrigen weiter und die Oberfläche zeigt, was fehlt.
"""

import logging
import shutil
import threading
import time
from datetime import date, datetime, timedelta

from garminconnect import (
    Garmin,
    GarminConnectAuthenticationError,
    GarminConnectTooManyRequestsError,
)
from garminconnect.activity_details import parse_activity_detail_metrics

from . import config
from .analysis import resample
from .db import Database

log = logging.getLogger("laufcoach")


class Unreachable(Exception):
    """Garmin Connect antwortet gar nicht."""


class Cancelled(Exception):
    """Die Verbindung wurde während des Abrufs getrennt."""


def _chunks(start: date, end: date, days: int):
    while start <= end:
        stop = min(start + timedelta(days - 1), end)
        yield start.isoformat(), stop.isoformat()
        start = stop + timedelta(1)


def _positive(value):
    """Garmin meldet fehlende Werte teils als -1 oder -2."""
    return value if value is not None and value >= 0 else None


# ---------------------------------------------------------------- Antworten lesen

def parse_summary(s: dict) -> dict:
    minutes = [s.get("moderateIntensityMinutes"), s.get("vigorousIntensityMinutes")]
    return {
        "rhr": s.get("restingHeartRate"), "hr_min": s.get("minHeartRate"), "hr_max": s.get("maxHeartRate"),
        "steps": s.get("totalSteps"), "step_goal": s.get("dailyStepGoal"),
        "calories": s.get("totalKilocalories"), "calories_active": s.get("activeKilocalories"),
        "stress": _positive(s.get("averageStressLevel")),
        "bb_high": s.get("bodyBatteryHighestValue"), "bb_low": s.get("bodyBatteryLowestValue"),
        "intensity_min": (minutes[0] or 0) + 2 * (minutes[1] or 0) if any(m is not None for m in minutes) else None,
    }


def parse_sleep_row(row: dict) -> dict:
    v = row.get("values") or row
    return {
        "sleep_s": v.get("totalSleepTimeInSeconds") or v.get("sleepTimeSeconds"),
        "deep_s": v.get("deepTime"), "light_s": v.get("lightTime"), "rem_s": v.get("remTime"),
        "awake_s": v.get("awakeTime"), "sleep_score": v.get("sleepScore"),
    }


def parse_sleep_day(data: dict) -> dict:
    d = (data or {}).get("dailySleepDTO") or {}
    return {
        "sleep_s": d.get("sleepTimeSeconds"), "deep_s": d.get("deepSleepSeconds"),
        "light_s": d.get("lightSleepSeconds"), "rem_s": d.get("remSleepSeconds"),
        "awake_s": d.get("awakeSleepSeconds"),
        "sleep_score": ((d.get("sleepScores") or {}).get("overall") or {}).get("value"),
    }


def parse_hrv(s: dict) -> dict:
    base = s.get("baseline") or {}
    return {"hrv": s.get("lastNightAvg"), "hrv_week": s.get("weeklyAvg"), "hrv_status": s.get("status"),
            "hrv_low": base.get("balancedLow"), "hrv_high": base.get("balancedUpper")}


def parse_activity(a: dict) -> dict:
    return {
        "id": a["activityId"], "start": (a.get("startTimeLocal") or "").replace("T", " "),
        "type": (a.get("activityType") or {}).get("typeKey") or "other", "name": a.get("activityName"),
        "distance": a.get("distance"), "duration": a.get("movingDuration") or a.get("duration"),
        "avg_hr": a.get("averageHR"), "max_hr": a.get("maxHR"), "elevation": a.get("elevationGain"),
        "cadence": a.get("averageRunningCadenceInStepsPerMinute"), "calories": a.get("calories"),
        "load": a.get("activityTrainingLoad"), "te_aerobic": a.get("aerobicTrainingEffect"),
        "te_anaerobic": a.get("anaerobicTrainingEffect"),
        **{f"z{i}": a.get(f"hrTimeInZone_{i}") for i in range(1, 6)},
    }


def parse_laps(data: dict) -> list[dict]:
    return [
        {"distance": lap.get("distance"), "duration": lap.get("duration"), "avg_hr": lap.get("averageHR"),
         "max_hr": lap.get("maxHR"), "kind": lap.get("intensityType")}
        for lap in (data or {}).get("lapDTOs") or []
    ]


# ---------------------------------------------------------------- Abruf

class Sync:
    """Ein Durchlauf. ``api`` ist der Garmin-Zugang oder die Beispieldaten."""

    def __init__(self, api, db: Database, progress=lambda text, share: None, pause: float = 0.25):
        self.api, self.db, self.progress, self.pause = api, db, progress, pause
        self.failed: list[str] = []
        self.answered = False

    def source(self, name: str, fn):
        """Eine Quelle abrufen; nur Anmelde- und Limitfehler brechen alles ab."""
        try:
            result = fn()
            self.answered = True
            return result
        except (GarminConnectAuthenticationError, GarminConnectTooManyRequestsError):
            raise
        except Exception as e:  # noqa: BLE001 – fremde Schnittstelle, Rest soll weiterlaufen
            log.warning("Garmin-Quelle %s nicht verfügbar: %s", name, e)
            self.failed.append(name)
            if not self.answered and len(self.failed) >= 3:
                raise Unreachable from e
            return None
        finally:
            time.sleep(self.pause)

    def run(self, today: date):
        last = self.db.get("last_sync")
        since = today - timedelta(config.DAILY_HISTORY_DAYS)
        if last:
            recent = max(since, date.fromisoformat(last[:10]) - timedelta(4))
            gap = self.db.get("gap") or {}
            if gap.get("since") and gap["tried"] != today.isoformat():
                since = max(since, date.fromisoformat(gap["since"]))  # Ausfall nachholen, höchstens einmal am Tag
            else:
                since = recent
        self._profile()
        self._daily(since, today)
        self._activities(since - timedelta(10) if last else since)
        self._run_details(today)
        self._remember_gap(since, today)
        self.db.set("last_sync", datetime.now().isoformat(timespec="seconds"))
        self.db.set("failed_sources", sorted(set(self.failed)))

    def _remember_gap(self, since: date, today: date):
        old = self.db.get("gap") or {}
        if self.failed:
            start = min(filter(None, [old.get("since"), since.isoformat()]))
            self.db.set("gap", {"since": start, "tried": today.isoformat()})
        elif old and since.isoformat() <= max(old["since"], (today - timedelta(config.DAILY_HISTORY_DAYS)).isoformat()):
            self.db.set("gap", None)

    def _profile(self):
        self.progress("Profil", 0.02)
        profile = self.db.get("profile", {})
        user = (self.source("Profil", self.api.get_user_profile) or {}).get("userData") or {}
        if user.get("birthDate"):
            profile["birth_date"] = user["birthDate"][:10]
        zones = self.source("Pulszonen", self.api.get_heart_rate_zones) or []
        by_sport = {z.get("sport"): z for z in zones}
        zone = by_sport.get("RUNNING") or by_sport.get("DEFAULT") or {}
        if zone.get("maxHeartRateUsed"):
            profile["hr_max"] = zone["maxHeartRateUsed"]
        self.db.set("profile", profile)

    def _daily(self, since: date, today: date):
        api, rows = self.api, {}

        def put(day, values):
            if day:
                rows.setdefault(day[:10], {}).update({k: v for k, v in values.items() if v is not None})

        self.progress("Tageswerte", 0.05)
        for a, b in _chunks(since, today, 28):
            data = self.source("Tageswerte", lambda: api.get_daily_summaries(a, b))
            for s in (data or {}).get("data") or []:
                put(s.get("calendarDate"), parse_summary(s))
        if not all(any(r.get(k) is not None for r in rows.values()) for k in ("steps", "rhr")):
            self._single_days(since, today, put)

        self.progress("Schlaf", 0.15)
        nights = self.source("Schlaf", lambda: api.get_sleep_daily(since.isoformat(), today.isoformat())) or []
        for row in nights:
            put(row.get("calendarDate"), parse_sleep_row(row))
        if not any(r.get("sleep_s") for r in rows.values()):
            # Sammelabruf leer: die letzten Nächte einzeln holen
            for i in range(min(14, (today - since).days + 1)):
                day = (today - timedelta(i)).isoformat()
                put(day, parse_sleep_day(self.source("Schlaf", lambda: api.get_sleep_data(day))))

        self.progress("HRV", 0.2)
        for a, b in _chunks(since, today, 28):
            data = self.source("HRV", lambda: api.get_hrv_data_range(a, b))
            for s in (data or {}).get("hrvSummaries") or []:
                put(s.get("calendarDate"), parse_hrv(s))

        self.progress("Trainingsbereitschaft", 0.25)
        for a, b in _chunks(since, today, 28):
            data = self.source("Trainingsbereitschaft", lambda: api.get_training_readiness_range(a, b))
            # je Tag zählt der Wert nach dem Aufwachen, sonst der erste
            entries = sorted(data or [], key=lambda e: (e.get("inputContext") != "AFTER_WAKEUP_RESET", e.get("timestamp") or ""))
            seen = set()
            for e in entries:
                if e.get("score") is not None and e.get("calendarDate") not in seen:
                    seen.add(e.get("calendarDate"))
                    minutes = e.get("recoveryTime")
                    put(e.get("calendarDate"), {"readiness": e["score"], "recovery_h": minutes / 60 if minutes is not None else None})

        self.progress("VO2max und Gewicht", 0.3)
        for a, b in _chunks(since, today, 90):
            for m in self.source("VO2max", lambda: api.get_max_metrics_range(a, b)) or []:
                g = m.get("generic") or {}
                put(g.get("calendarDate"), {"vo2max": g.get("vo2MaxPreciseValue") or g.get("vo2MaxValue")})
            data = self.source("Gewicht", lambda: api.get_body_composition(a, b)) or {}
            for w in data.get("dateWeightList") or []:
                if w.get("weight"):
                    put(w.get("calendarDate"), {"weight": w["weight"] / 1000, "body_fat": w.get("bodyFat")})
        self.db.upsert_daily(rows)

    def _single_days(self, since: date, today: date, put):
        """Ersatz für den Sammelabruf: Bei manchen Konten ist er leer, ohne einen Fehler zu melden."""
        known = self.db.daily((today - timedelta(config.DAILY_HISTORY_DAYS)).isoformat())
        fill = self.db.get("single_days") != today.isoformat()  # Lücken höchstens einmal am Tag auffüllen
        recent = (today - since).days + 1
        # 42 Tage braucht die Tagesform für den Normalbereich beim Ruhepuls
        few = sum(d["rhr"] is not None for d in known) < 14

        def summary(day):
            try:
                return self.api.get_user_summary(day)
            except GarminConnectAuthenticationError as e:  # meldet die Bibliothek auch bei gesperrten Tageswerten
                raise ValueError(str(e)) from e

        for i in range(42 if fill and few else min(42, recent)):
            day = (today - timedelta(i)).isoformat()
            data = self.source("Tageswerte", lambda: summary(day))
            if data is None:
                break
            put(day, parse_summary(data))

        start = today - timedelta(config.DAILY_HISTORY_DAYS) if fill and not any(d["steps"] for d in known) else since
        for s in self.source("Schritte", lambda: self.api.get_daily_steps(start.isoformat(), today.isoformat())) or []:
            put(s.get("calendarDate"), {"steps": s.get("totalSteps"), "step_goal": s.get("stepGoal")})
        if not {"Tageswerte", "Schritte"} & set(self.failed):
            self.db.set("single_days", today.isoformat())

    def _activities(self, since: date):
        self.progress("Aktivitäten", 0.35)
        rows = self.source("Aktivitäten", lambda: self.api.get_activities_by_date(since.isoformat()))
        if rows is not None:
            self.db.replace_activities(since.isoformat(), [parse_activity(a) for a in rows if a.get("activityId")])

    def _run_details(self, today: date):
        missing = self.db.runs_without_details((today - timedelta(config.STREAM_HISTORY_DAYS)).isoformat())
        for n, run_id in enumerate(missing):
            self.progress(f"Lauf {n + 1} von {len(missing)}", 0.4 + 0.6 * n / len(missing))
            # maxpoly=0: GPS-Strecke wird nicht gebraucht und nicht gespeichert
            details = self.source("Laufdetails", lambda: self.api.get_activity_details(run_id, 4000, 0))
            laps = self.source("Runden", lambda: self.api.get_activity_splits(run_id))
            if details is not None:
                self.db.save_details(run_id, parse_laps(laps), resample(parse_activity_detail_metrics(details)))


class Service:
    """Hält Anmeldung und Hintergrundabruf zusammen."""

    def __init__(self, db: Database):
        self.db = db
        self.api: Garmin | None = None
        self.syncing = False
        self.progress = {"text": "", "share": 0.0}
        self.error: str | None = None
        self._pending: tuple[Garmin, dict] | None = None
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._cancel = threading.Event()

    # --- Anmeldung ---
    @property
    def logged_in(self) -> bool:
        return self.db.get("account") is not None

    def login(self, email: str, password: str) -> str:
        """Gibt ``"ok"`` oder ``"mfa"`` zurück. Das Passwort wird nicht gespeichert."""
        self._check_blocked()
        api = Garmin(email, password, return_on_mfa=True)
        try:
            state, client_state = api.login()
        except GarminConnectTooManyRequestsError:
            self._block()
            raise
        if state == "needs_mfa":
            self._pending = (api, client_state)
            return "mfa"
        self._finish_login(api)
        return "ok"

    def submit_mfa(self, code: str):
        if not self._pending:
            raise GarminConnectAuthenticationError("Die Anmeldung ist abgelaufen. Bitte neu anmelden.")
        api, client_state = self._pending
        api.resume_login(client_state, code)
        self._pending = None
        self._finish_login(api)

    def _finish_login(self, api: Garmin):
        api.password = None
        account = api.profile_id or api.display_name or "garmin"
        if self.db.get("last_account") not in (None, account):
            self.db.clear()  # Daten zweier Konten nicht mischen
        config.TOKEN_DIR.mkdir(parents=True, exist_ok=True)
        api.client.dump(str(config.TOKEN_DIR))
        api.client.load(str(config.TOKEN_DIR))  # merkt sich den Ort, damit erneuerte Tokens dort landen
        self.api, self.error = api, None
        self.db.set("account", {"name": api.full_name})
        self.db.set("last_account", account)
        self.request_sync()

    def logout(self):
        self._cancel.set()
        with self._lock:
            self._cancel.clear()
            self.api = None
            shutil.rmtree(config.TOKEN_DIR, ignore_errors=True)
            self.db.set("account", None)

    # --- Limit ---
    def blocked_until(self) -> str | None:
        until = self.db.get("blocked_until")
        return until if until and until > datetime.now().isoformat() else None

    def _block(self):
        until = datetime.now() + timedelta(hours=config.RATE_LIMIT_PAUSE_HOURS)
        self.db.set("blocked_until", until.isoformat(timespec="seconds"))

    def _check_blocked(self):
        if self.blocked_until():
            raise GarminConnectTooManyRequestsError("blocked")

    # --- Abruf ---
    def request_sync(self):
        self._wake.set()

    def start(self):
        threading.Thread(target=self._loop, daemon=True).start()

    def _due(self) -> bool:
        last = self.db.get("last_sync")
        return not last or datetime.now() - datetime.fromisoformat(last) > timedelta(hours=config.SYNC_INTERVAL_HOURS)

    def _loop(self):
        retry_at = 0.0
        while True:
            asked = self._wake.wait(60)
            self._wake.clear()
            if not self.logged_in or self.blocked_until():
                continue
            if asked or (self._due() and time.monotonic() >= retry_at):
                retry_at = time.monotonic() + 900  # nach einem Fehler nicht im Minutentakt
                self.sync_now()

    def sync_now(self):
        with self._lock:
            self.syncing, self.error = True, None
            try:
                if self.api is None:
                    self.api = self._restore()
                Sync(self.api, self.db, self._set_progress).run(date.today())
            except GarminConnectTooManyRequestsError:
                self._block()
                self.error = "rate_limit"
            except Cancelled:
                pass
            except Unreachable:
                self.error = "offline"
            except GarminConnectAuthenticationError:
                self.api = None
                self.db.set("account", None)
                self.error = "login_expired"
            except Exception:  # noqa: BLE001
                log.exception("Abruf fehlgeschlagen")
                self.error = "unknown"
            finally:
                self.syncing = False

    @staticmethod
    def _restore() -> Garmin:
        """Gespeicherte Anmeldung laden; erneuert wird sie beim ersten Abruf."""
        api = Garmin()
        try:
            api.client.load(str(config.TOKEN_DIR))
        except Exception as e:  # noqa: BLE001 – Datei fehlt oder ist beschädigt
            raise GarminConnectAuthenticationError("Keine gespeicherte Anmeldung") from e
        return api

    def _set_progress(self, text: str, share: float):
        if self._cancel.is_set():
            raise Cancelled
        self.progress = {"text": text, "share": share}
