"""Ziel mit Datum: Countdown, Prognose und was sich dadurch am Plan ändert."""

from datetime import date, timedelta

from . import physiology as phys

# Abschnitte im Zieltempo (Anzahl, Minuten, Trabpause), Obergrenze für den langen Lauf, üblicher Pulsbereich (Anteil HFmax)
RACES = {
    "5": {"name": "5 km", "meters": 5000, "reps": (5, 3, 2), "long": 12, "hr": (0.90, 0.95)},
    "10": {"name": "10 km", "meters": 10000, "reps": (4, 6, 2), "long": 14, "hr": (0.87, 0.92)},
    "21": {"name": "Halbmarathon", "meters": 21097.5, "reps": (3, 10, 2), "long": 18, "hr": (0.83, 0.89)},
    "42": {"name": "Marathon", "meters": 42195, "reps": (3, 14, 2), "long": 30, "hr": (0.79, 0.85)},
}
RACE_PACE_DAYS = 56  # so lange vorher kommt Training im Zieltempo dazu
# Zwei Wochen vorher gut 40 % weniger Umfang bei gleichem Tempo (Bosquet u. a. 2007, 27 Studien)
TAPER_DAYS, TAPER_SHARE = 14, 0.55
# Letzte Tage: Abstand zum Wettkampf -> Einheit
FINAL = {9: "4x4", 7: "easy", 4: "race", 2: "easy", 0: "event"}


def outlook(goal: dict | None, vdot: float, hr_max: float, today: date) -> dict | None:
    """Alles zum Ziel; ``None`` ohne Ziel oder wenn der Tag vorbei ist."""
    if not goal or date.fromisoformat(goal["date"]) < today:
        return None
    race, day = RACES[goal["race"]], date.fromisoformat(goal["date"])
    forecast = phys.race_time(vdot, race["meters"])
    target = goal.get("seconds") or forecast
    # Geübt wird höchstens 3 % schneller als heute möglich, sonst wird jede Einheit zum Rennen
    speed = race["meters"] / max(target, forecast * 0.97)
    lo, hi = race["hr"]
    start = min(date.fromisoformat(goal["set"]), today)
    marks = [("Aufbau", "long", start), ("Zieltempo", "hard", max(start, day - timedelta(RACE_PACE_DAYS))),
             ("Entlasten", "easy", max(start, day - timedelta(TAPER_DAYS)))]
    ends = [m[2] for m in marks[1:]] + [day]
    return {
        "race": goal["race"], "name": race["name"], "meters": race["meters"], "date": goal["date"], "days": (day - today).days,
        "seconds": goal.get("seconds"), "forecast": forecast, "long": race["long"], "done": (today - start).days,
        "phases": [{"name": n, "kind": k, "days": (end - begin).days} for (n, k, begin), end in zip(marks, ends) if end > begin],
        "zone": {"pace_slow": phys.pace(speed) + 3, "pace_fast": phys.pace(speed) - 3, "hr_low": round(lo * hr_max), "hr_high": round(hi * hr_max),
                 "reps": race["reps"], "name": race["name"], "meters": race["meters"], "seconds": target},
    }


def final_days(days_left: int, free: set[int]) -> dict[int, str]:
    """Die letzten zehn Tage folgen einem festen Ablauf. ``free``: Tage (0 = heute), an denen gelaufen werden kann."""
    plan = {}
    for before, kind in FINAL.items():
        slot = days_left - before
        if kind != "event" and slot not in free:
            slot -= 1  # lieber einen Tag früher als näher am Wettkampf
        if 0 <= slot <= 6 and (kind == "event" or slot in free) and slot not in plan:
            plan[slot] = kind
    return plan
