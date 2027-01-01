"""Kleine SQLite-Schicht. Tageswerte liegen als Spalten, Laufdetails als JSON."""

import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

DAILY_COLUMNS = (
    "rhr hr_min hr_max steps step_goal calories calories_active stress bb_high bb_low "
    "intensity_min sleep_s deep_s light_s rem_s awake_s sleep_score hrv hrv_week hrv_low "
    "hrv_high hrv_status readiness recovery_h vo2max weight body_fat"
).split()

ACTIVITY_COLUMNS = (
    "start type name distance duration avg_hr max_hr elevation cadence calories load "
    "te_aerobic te_anaerobic z1 z2 z3 z4 z5"
).split()

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS daily (date TEXT PRIMARY KEY, {", ".join(DAILY_COLUMNS)});
CREATE TABLE IF NOT EXISTS activities (id INTEGER PRIMARY KEY, {", ".join(ACTIVITY_COLUMNS)});
CREATE INDEX IF NOT EXISTS activities_start ON activities(start);
CREATE TABLE IF NOT EXISTS run_details (id INTEGER PRIMARY KEY, laps TEXT, stream TEXT);
CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, effort INTEGER, text TEXT, shoe INTEGER);
CREATE TABLE IF NOT EXISTS plans (date TEXT PRIMARY KEY, workout TEXT);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"""


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._write_lock = threading.Lock()
        with self.connect() as con:
            con.executescript(SCHEMA)
        os.chmod(path, 0o600)

    @contextmanager
    def connect(self):
        con = sqlite3.connect(self.path, timeout=30)
        con.row_factory = sqlite3.Row
        try:
            with con:
                yield con
        finally:
            con.close()

    def _query(self, sql, args=()):
        with self.connect() as con:
            return [dict(r) for r in con.execute(sql, args)]

    # --- Tageswerte ---
    def upsert_daily(self, rows: dict[str, dict]):
        """``rows``: Datum -> Teilwerte. Leere Werte überschreiben nichts."""
        with self._write_lock, self.connect() as con:
            for day, values in rows.items():
                values = {k: v for k, v in values.items() if k in DAILY_COLUMNS and v is not None}
                if not values:
                    continue
                cols = list(values)
                con.execute(
                    f"INSERT INTO daily (date, {', '.join(cols)}) VALUES (?{', ?' * len(cols)}) "
                    f"ON CONFLICT(date) DO UPDATE SET {', '.join(f'{c}=excluded.{c}' for c in cols)}",
                    [day, *values.values()],
                )

    def daily(self, since: str = "0000") -> list[dict]:
        return self._query("SELECT * FROM daily WHERE date >= ? ORDER BY date", (since,))

    # --- Aktivitäten ---
    def replace_activities(self, since: str, rows: list[dict]):
        """Ersetzt alles ab ``since``, damit in Garmin Gelöschtes hier auch verschwindet."""
        with self._write_lock, self.connect() as con:
            keep = {r["id"] for r in rows}
            old = [r["id"] for r in con.execute("SELECT id FROM activities WHERE start >= ?", (since,))]
            for gone in set(old) - keep:
                con.execute("DELETE FROM activities WHERE id = ?", (gone,))
                con.execute("DELETE FROM run_details WHERE id = ?", (gone,))
                con.execute("DELETE FROM notes WHERE id = ?", (gone,))
            for r in rows:
                con.execute(
                    f"INSERT OR REPLACE INTO activities (id, {', '.join(ACTIVITY_COLUMNS)}) "
                    f"VALUES (?{', ?' * len(ACTIVITY_COLUMNS)})",
                    [r["id"], *(r.get(c) for c in ACTIVITY_COLUMNS)],
                )

    def activities(self, since: str = "0000") -> list[dict]:
        return self._query("SELECT * FROM activities WHERE start >= ? ORDER BY start", (since,))

    def runs_without_details(self, since: str) -> list[int]:
        rows = self._query(
            "SELECT a.id FROM activities a LEFT JOIN run_details d ON d.id = a.id "
            "WHERE a.type LIKE '%running%' AND a.start >= ? AND d.id IS NULL ORDER BY a.start DESC",
            (since,),
        )
        return [r["id"] for r in rows]

    def save_details(self, activity_id: int, laps: list, stream: dict | None):
        with self._write_lock, self.connect() as con:
            con.execute(
                "INSERT OR REPLACE INTO run_details VALUES (?, ?, ?)",
                (activity_id, json.dumps(laps), json.dumps(stream)),
            )

    def details(self, since: str = "0000") -> dict[int, dict]:
        rows = self._query(
            "SELECT d.* FROM run_details d JOIN activities a ON a.id = d.id WHERE a.start >= ?", (since,)
        )
        return {r["id"]: {"laps": json.loads(r["laps"]), "stream": json.loads(r["stream"])} for r in rows}

    # --- Eigene Angaben zu Läufen und was geplant war ---
    def notes(self) -> dict[int, dict]:
        return {r.pop("id"): r for r in self._query("SELECT * FROM notes")}

    def save_note(self, run_id: int, effort: int | None, text: str, shoe: int | None):
        with self._write_lock, self.connect() as con:
            con.execute("INSERT OR REPLACE INTO notes VALUES (?, ?, ?, ?)", (run_id, effort, text, shoe))

    def plans(self) -> dict[str, dict | None]:
        return {r["date"]: json.loads(r["workout"]) for r in self._query("SELECT * FROM plans ORDER BY date")}

    def save_plans(self, plans: dict[str, dict | None]):
        with self._write_lock, self.connect() as con:
            con.executemany("INSERT OR REPLACE INTO plans VALUES (?, ?)", [(d, json.dumps(w)) for d, w in plans.items()])

    # --- Sonstiges ---
    def get(self, key: str, default=None):
        rows = self._query("SELECT value FROM meta WHERE key = ?", (key,))
        return json.loads(rows[0]["value"]) if rows else default

    def set(self, key: str, value):
        with self._write_lock, self.connect() as con:
            con.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (key, json.dumps(value)))

    def clear(self):
        with self._write_lock, self.connect() as con:
            for table in ("daily", "activities", "run_details", "notes", "plans", "meta"):
                con.execute(f"DELETE FROM {table}")
