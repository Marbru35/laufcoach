"""Wettervorhersage von Open-Meteo (kostenlos, ohne Konto). Verschickt wird nur der Ort aus den Einstellungen."""

import json
import re
import time
from collections import Counter
from datetime import date
from statistics import median
from urllib.parse import urlencode
from urllib.request import urlopen

CACHE_SECONDS = 1800
FIELDS = "temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m"
# Tageszeiten mit den Stunden, aus denen der Wert gebildet wird
PARTS = (("Morgens", 7, 9), ("Mittags", 12, 14), ("Abends", 17, 19))
SNOW = {71, 73, 75, 77, 85, 86}
ICE = {48, 56, 57, 66, 67}

_cache: dict[tuple, tuple[float, dict]] = {}


class NotFound(Exception):
    """Den Ort kennt der Wetterdienst nicht."""


def _get(host: str, path: str, **params) -> dict:
    with urlopen(f"https://{host}/v1/{path}?{urlencode(params)}", timeout=8) as res:  # noqa: S310 – feste Adresse
        return json.load(res)


def find_place(text: str) -> dict:
    """Ort suchen; nach einem Komma darf Bundesland oder Land stehen ("Neustadt, Bayern")."""
    name, _, region = (x.strip() for x in text.partition(","))
    hits = _get("geocoding-api.open-meteo.com", "search", name=name, count=20, language="de").get("results") or []
    if region:
        hits = [h for h in hits if region.lower() in f"{h.get('admin1')} {h.get('admin2')} {h.get('country')}".lower()]
    if not hits:
        raise NotFound
    h = hits[0]
    return {"name": h["name"], "region": h.get("admin1") or h.get("country") or "", "lat": round(h["latitude"], 2), "lon": round(h["longitude"], 2)}


def suggest_place(runs: list[dict]) -> str | None:
    """Garmin nennt Läufe "Ort Laufen". Der häufigste Ort ist ein guter Vorschlag."""
    names = Counter(m[1] for r in runs if (m := re.fullmatch(r"(.{2,40}) (?:Laufen|Running|Laufsport)", r["name"] or "")))
    place, count = names.most_common(1)[0] if names else (None, 0)
    return place if count >= 3 else None


def usual_part(runs: list[dict], day: date) -> int:
    """Zu welcher Tageszeit läufst du werktags oder am Wochenende meistens?"""
    weekend = day.weekday() > 4
    hours = [int(r["start"][11:13]) for r in runs[-60:] if (date.fromisoformat(r["start"][:10]).weekday() > 4) == weekend]
    hour = median(hours) if hours else 18
    return 0 if hour < 11 else 1 if hour < 16 else 2


def _forecast(place: dict) -> dict:
    key = place["lat"], place["lon"]
    at, data = _cache.get(key, (0.0, {}))
    if not data or time.monotonic() - at > CACHE_SECONDS:
        data = _get("api.open-meteo.com", "forecast", latitude=key[0], longitude=key[1], hourly=FIELDS, daily="sunrise,sunset",
                    forecast_days=8, timezone="auto")
        _cache.clear()
        _cache[key] = time.monotonic(), data
    return data


def sky(codes: list[int], rain: float) -> str:
    """Ein Zeichen für die Tageszeit: das unangenehmste Wetter zählt."""
    if any(c >= 95 for c in codes):
        return "storm"
    if any(c in SNOW for c in codes):
        return "snow"
    if rain >= 0.2 or any(51 <= c <= 67 or 80 <= c <= 82 for c in codes):
        return "rain"
    if any(c in (45, 48) for c in codes):
        return "fog"
    return "sun" if median(codes) <= 1 else "partly" if median(codes) <= 2 else "cloud"


def advice(p: dict) -> tuple[list[str], list[str]]:
    """Kleidung und Hinweise. Maßstab ist die gefühlte Temperatur; beim Laufen wird es schnell wärmer."""
    feels = p["feels"]
    if feels >= 16:
        wear = ["Kurze Hose", "T-Shirt"]
    elif feels >= 10:
        wear = ["Kurze Hose", "Langarmshirt"]
    elif feels >= 5:
        wear = ["Lange Hose", "Langarmshirt"]
    elif feels >= -2:
        wear = ["Lange Hose", "Zwei Schichten", "Handschuhe"]
    else:
        wear = ["Lange Hose", "Zwei bis drei Schichten", "Handschuhe", "Mütze"]
    if p["sky"] in ("rain", "storm", "snow") and p["rain"] >= 50 and feels < 16:
        wear.append("Regenjacke")
    elif p["wind"] >= 30 and feels < 12:
        wear.append("Windjacke")
    if wear[-1].endswith("jacke") and "Zwei Schichten" in wear:
        wear[wear.index("Zwei Schichten")] = "Langarmshirt"  # die Jacke ist die zweite Schicht
    if p["dark"]:
        wear.append("Stirnlampe")
    notes = []
    if p["sky"] == "storm":
        notes.append("Gewitter möglich. Lieber verschieben.")
    if p["ice"]:
        notes.append("Es kann glatt sein.")
    if p["temp"] >= 22:
        notes.append("Warm: nach Puls laufen, nicht nach Tempo.")
    return wear, notes


def for_day(place: dict, day: date) -> list[dict]:
    """Morgens, mittags und abends. Leer, wenn die Vorhersage nicht so weit reicht."""
    data = _forecast(place)
    hourly, prefix = data["hourly"], day.isoformat()
    sun = dict(zip(data["daily"]["time"], zip(data["daily"]["sunrise"], data["daily"]["sunset"])))
    parts = []
    for name, first, last in PARTS:
        rows = [i for i, t in enumerate(hourly["time"]) if t[:10] == prefix and first <= int(t[11:13]) <= last]

        def values(field):
            return [hourly[field][i] for i in rows if hourly[field][i] is not None]

        if not values("temperature_2m") or not values("weather_code"):
            continue
        temp, fall, codes = values("temperature_2m"), sum(values("precipitation")), [int(c) for c in values("weather_code")]
        middle = f"{prefix}T{(first + last) // 2:02d}:00"
        rise, down = sun.get(prefix, ("", "~"))
        part = {
            "name": name, "temp": round(sum(temp) / len(temp)), "feels": round(sum(values("apparent_temperature")) / len(temp)),
            "rain": max(values("precipitation_probability"), default=0), "wind": round(max(values("wind_speed_10m"), default=0)),
            "sky": sky(codes, fall), "dark": not rise <= middle <= down,
            "ice": min(temp) <= 1 and (fall > 0 or any(c in SNOW | ICE for c in codes)),
        }
        part["wear"], part["notes"] = advice(part)
        parts.append(part)
    return parts
