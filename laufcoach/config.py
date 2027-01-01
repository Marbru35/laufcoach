"""Pfade und Standardwerte. Alle Daten bleiben im Ordner ``data`` neben der App."""

import os
from pathlib import Path

DATA_DIR = Path(os.getenv("LAUFCOACH_DATA", Path(__file__).resolve().parent.parent / "data"))
TOKEN_DIR = DATA_DIR / "garmin-token"
PORT = int(os.getenv("LAUFCOACH_PORT", "8765"))
# Adresse des vorgeschalteten Servers, der die Anmeldung übernimmt (Home Assistant).
# Leer = Betrieb auf dem eigenen Rechner, nur über localhost erreichbar.
PROXY = os.getenv("LAUFCOACH_PROXY", "")

DAILY_HISTORY_DAYS = 365    # Gesundheitsdaten beim ersten Abruf
STREAM_HISTORY_DAYS = 180   # Sekundendaten (Puls/Tempo) der Läufe
SYNC_INTERVAL_HOURS = 2
RATE_LIMIT_PAUSE_HOURS = 6  # Pause, wenn Garmin "zu viele Anfragen" meldet

DEFAULT_SETTINGS = {
    "hr_max": None,          # None = automatisch
    "runs_per_week": 3,      # 4x4, langer Lauf und ein lockerer
    "long_run_day": 6,       # 0 = Montag … 6 = Sonntag
}
