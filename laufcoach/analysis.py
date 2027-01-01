"""Auswertung der Läufe: Bestleistungen, Intervall-Erkennung, Puls-Tempo-Modell, HFmax."""

from datetime import date, timedelta
from statistics import fmean as mean, median, pstdev

from . import physiology as phys

DT = 5  # Raster der gespeicherten Laufdaten in Sekunden
EFFORT_SECONDS = (300, 480, 600, 900, 1200, 1800, 2400, 3600)


def is_run(a: dict) -> bool:
    return "running" in (a["type"] or "")


def has_reliable_speed(a: dict) -> bool:
    """Laufband-/Indoor-Tempo schätzt die Uhr nur aus der Armbewegung."""
    return is_run(a) and not any(w in a["type"] for w in ("treadmill", "indoor", "virtual"))


def days_ago(day: str, today: date) -> int:
    return (today - date.fromisoformat(day[:10])).days


# ---------------------------------------------------------------- Rohdaten -> Raster

def resample(samples: list[dict]) -> dict | None:
    """Garmin-Messpunkte auf ein 5-Sekunden-Raster bringen (Tempo, Puls, Höhe)."""
    points = []
    for s in samples:
        t = s.get("sumDuration")
        if t is None:
            t = s.get("sumElapsedDuration")
        d = s.get("sumDistance")
        if t is None or d is None or (points and t <= points[-1][0]):
            continue
        points.append((t, d, s.get("directHeartRate"), s.get("directGradeAdjustedSpeed"), s.get("directElevation")))
    if len(points) < 20:
        return None

    n = int(points[-1][0] // DT)
    dist, hr, gap, alt = [], [], [], []
    i = 0
    for k in range(n + 1):
        t = k * DT
        while i + 1 < len(points) - 1 and points[i + 1][0] <= t:
            i += 1
        p, q = points[i], points[i + 1]
        w = min(1.0, max(0.0, (t - p[0]) / (q[0] - p[0])))
        dist.append(p[1] + w * (q[1] - p[1]))
        near = p if w < 0.5 else q
        hr.append(near[2])
        gap.append(near[3])
        alt.append(near[4])

    v = [max(0.0, min(8.0, (dist[k + 1] - dist[k]) / DT)) for k in range(n)]
    known = [(g, s) for g, s in zip(gap, v) if g and s > 1.5]
    ratio = median(g / s for g, s in known) if len(known) > n / 2 else 0
    use_gap = 0.7 < ratio < 1.4  # sonst fehlt der Wert oder die Einheit passt nicht
    return {
        "v": [round(x, 3) for x in v],
        "gap": [round(g, 3) if g is not None else None for g in gap[:n]] if use_gap else None,
        "hr": [round(h) if h else None for h in hr[:n]],
        "alt": [round(a, 1) if a is not None else None for a in alt[:n]],
    }


# ---------------------------------------------------------------- Kennzahlen je Lauf

def best_efforts(stream: dict) -> list[dict]:
    """Schnellste durchgehende Abschnitte mit mittlerem Puls."""
    v, hr = stream["v"], stream["hr"]
    cum = [0.0]
    for x in v:
        cum.append(cum[-1] + x * DT)
    out = []
    for sec in EFFORT_SECONDS:
        n = sec // DT
        if len(v) < n:
            break
        k = max(range(len(v) - n + 1), key=lambda j: cum[j + n] - cum[j])
        beats = [h for h in hr[k:k + n] if h]
        out.append({
            "seconds": sec,
            "speed": (cum[k + n] - cum[k]) / sec,
            "hr": mean(beats) if len(beats) > n / 2 else None,
        })
    return out


BEST_METERS = (("1 km", 1000), ("5 km", 5000), ("10 km", 10000), ("Halbmarathon", 21097.5))


def fastest(stream: dict, meters: float) -> float | None:
    """Kürzeste Zeit in Sekunden für eine Strecke, irgendwo innerhalb des Laufs."""
    cum = [0.0]
    for x in stream["v"]:
        cum.append(cum[-1] + x * DT)
    best, j = None, 0
    for i, begin in enumerate(cum):
        while j < len(cum) and cum[j] - begin < meters:
            j += 1
        if j == len(cum):
            break
        last = (meters - (cum[j - 1] - begin)) / (cum[j] - cum[j - 1])
        seconds = (j - 1 - i + last) * DT
        best = seconds if best is None else min(best, seconds)
    return best


def peak_hr(stream: dict, seconds: int = 30) -> float | None:
    """Höchster über 30 s gehaltener Puls – einzelne Messfehler zählen nicht."""
    n = seconds // DT
    hr = stream["hr"]
    windows = [hr[i:i + n] for i in range(len(hr) - n + 1)]
    return max((mean(w) for w in windows if all(w)), default=None)


def steady_points(stream: dict) -> list[tuple[float, float]]:
    """(Tempo, Puls) aus gleichmäßigen 3-Minuten-Abschnitten zwischen Minute 6 und 45."""
    speed = stream["gap"] or stream["v"]
    hr, n, out = stream["hr"], 180 // DT, []
    start, stop = 360 // DT, min(len(speed), 2700 // DT)
    for i in range(start, stop - n + 1, n):
        s = [x for x in speed[i:i + n] if x is not None]
        beats = hr[i + n // 3:i + n]  # Puls hinkt dem Tempo hinterher
        if len(s) < n * 0.9 or not all(beats):
            continue
        m = mean(s)
        half = len(beats) // 2
        drift = abs(mean(beats[half:]) - mean(beats[:half]))
        if m > 1.8 and pstdev(s) / m < 0.10 and drift < 5:
            out.append((m, mean(beats)))
    return out


def _smooth(x: list[float], w: int) -> list[float]:
    r = w // 2
    return [mean(x[max(0, i - r):i + r + 1]) for i in range(len(x))]


def _bouts_from_laps(laps: list[dict]) -> list[tuple[int, int]] | None:
    """Belastungsabschnitte eines strukturierten Workouts (Start, Ende in Sekunden)."""
    kinds = {(lap.get("kind") or "").upper() for lap in laps}
    if not kinds & {"RECOVERY", "REST"}:
        return None  # nur automatische Kilometer-Runden
    bouts, t = [], 0.0
    for lap in laps:
        end = t + (lap["duration"] or 0)
        if (lap.get("kind") or "").upper() in ("INTERVAL", "ACTIVE"):
            bouts.append((round(t), round(end)))
        t = end
    return bouts


def _bouts_from_speed(v: list[float]) -> list[tuple[int, int]]:
    """Schnelle Abschnitte über eine Tempo-Schwelle finden (ohne Runden-Info)."""
    s = _smooth(v, 5)
    ranked = sorted(s)
    slow, fast = ranked[int(len(s) * 0.25)], ranked[int(len(s) * 0.93)]
    if fast < slow * 1.12:
        return []
    limit = (slow + fast) / 2
    bouts, begin = [], None
    for i, x in enumerate([*s, 0.0]):
        if x >= limit and begin is None:
            begin = i
        elif x < limit and begin is not None:
            if bouts and begin - bouts[-1][1] <= 2:
                bouts[-1] = (bouts[-1][0], i)
            else:
                bouts.append((begin, i))
            begin = None
    return [(a * DT, b * DT) for a, b in bouts if (b - a) * DT >= 40]


def find_intervals(stream: dict, laps: list[dict]) -> dict | None:
    """Erkennt Intervalleinheiten und bewertet jede Wiederholung."""
    v, hr = stream["v"], stream["hr"]
    from_laps = _bouts_from_laps(laps)
    bouts = from_laps if from_laps is not None else _bouts_from_speed(v)
    if len(bouts) < 3:
        return None
    typical = median(b - a for a, b in bouts)
    bouts = [(a, b) for a, b in bouts if 0.75 * typical <= b - a <= 1.25 * typical]
    if len(bouts) < 3 or not 30 <= typical <= 1300:
        return None

    reps = []
    for a, b in bouts:
        i, j = a // DT, min(len(v), b // DT)
        if j - i < 4:
            return None
        beats = [h for h in hr[i:min(len(hr), j + 3)] if h]
        reps.append({
            "seconds": b - a,
            "speed": mean(v[i:j]),
            "hr": round(mean(beats)) if beats else None,
            "hr_peak": max(beats) if beats else None,
        })
    pauses = [x for (_, e), (s, _) in zip(bouts, bouts[1:]) for x in v[e // DT:s // DT]]
    speeds = [r["speed"] for r in reps]
    if not pauses or mean(speeds) < 1.12 * mean(pauses) or pstdev(speeds) / mean(speeds) > 0.12:
        return None
    k = max(1, len(reps) // 2)
    return {
        "reps": reps,
        "seconds": typical,
        "speed": mean(speeds),
        "fade": 1 - mean(speeds[-k:]) / mean(speeds[:k]),
        "is_4x4": 210 <= typical <= 270 and 3 <= len(reps) <= 6,
    }


# ---------------------------------------------------------------- über alle Läufe

def summarize_runs(activities: list[dict], details: dict[int, dict]) -> list[dict]:
    runs = []
    for a in activities:
        if not is_run(a) or not a["distance"] or not a["duration"]:
            continue
        d = details.get(a["id"]) or {}
        stream = d.get("stream")
        run = {**a, "speed": a["distance"] / a["duration"], "reliable": has_reliable_speed(a),
               "efforts": [], "steady": [], "peak": None, "intervals": None, "beats": [], "fast": {}}
        if run["reliable"]:
            # Ohne Verlauf zählt nur ein Lauf, der genau so lang war
            run["fast"] = {m: t for _, m in BEST_METERS if (
                t := fastest(stream, m) if stream else a["duration"] * m / a["distance"] if m <= a["distance"] <= 1.03 * m else None)}
        if stream:
            run["beats"] = [h for h in stream["hr"] if h]
            run["peak"] = peak_hr(stream)
            run["intervals"] = find_intervals(stream, d["laps"])
            if run["reliable"]:
                run["efforts"] = best_efforts(stream)
                run["steady"] = steady_points(stream)
        runs.append(run)
    return runs


def week_of(day: str) -> date:
    d = date.fromisoformat(day[:10])
    return d - timedelta(d.weekday())


def bests(runs: list[dict]) -> dict:
    """Schnellste Zeiten, längster Lauf, stärkste Woche. ``before``: der Wert, der vorher galt."""
    times = []
    for name, meters in BEST_METERS:
        ranked = [(r["fast"][meters], r) for r in runs if r["fast"].get(meters)]
        if ranked:
            seconds, run = min(ranked, key=lambda x: x[0])
            earlier = [t for t, r in ranked if r["start"] < run["start"]]
            times.append({"name": name, "seconds": seconds, "id": run["id"], "date": run["start"][:10], "before": min(earlier, default=None)})
    weeks: dict[date, float] = {}
    for r in runs:
        weeks[week_of(r["start"])] = weeks.get(week_of(r["start"]), 0) + r["distance"]
    longest = max(runs, key=lambda r: r["distance"], default=None)
    top = max(weeks, key=weeks.get, default=None)
    return {
        "times": times,
        "longest": longest and {"meters": longest["distance"], "id": longest["id"], "date": longest["start"][:10]},
        "week": top and {"meters": weeks[top], "date": top.isoformat()},
    }


def estimate_hr_max(runs, settings, profile, today: date) -> dict | None:
    if settings.get("hr_max"):
        return {"value": settings["hr_max"], "source": "von dir eingestellt"}
    peaks = sorted((r["peak"] for r in runs if r["peak"]), reverse=True)
    observed = round(peaks[1] if len(peaks) > 2 else peaks[0]) if peaks else None
    configured = profile.get("hr_max")
    if configured and configured >= (observed or 0):
        return {"value": round(configured), "source": "aus deinem Garmin-Profil"}
    by_age = None
    if profile.get("birth_date"):
        age = (today - date.fromisoformat(profile["birth_date"])).days / 365.25
        by_age = round(208 - 0.7 * age)
    if observed and observed >= (by_age or 0):
        return {"value": observed, "source": "höchster Puls in deinen Läufen"}
    if by_age:
        return {"value": by_age, "source": "aus deinem Alter geschätzt"}
    return {"value": observed, "source": "höchster Puls in deinen Läufen"} if observed else None


# Was kürzer ist, zählt nicht als langer Lauf: beide Grenzen müssen erreicht sein.
LONG_METERS, LONG_SECONDS = 10_000, 3600


def label_run(run: dict, runs: list[dict], hr_max: float | None) -> str:
    if run["intervals"]:
        return "4x4" if run["intervals"]["is_4x4"] else "intervals"
    if hr_max:
        sustained = [e["hr"] for e in run["efforts"] if e["seconds"] >= 900 and e["hr"]]
        if max([run["avg_hr"] or 0, *sustained]) >= 0.86 * hr_max:
            return "tempo"
    recent = [r["distance"] for r in runs if abs(days_ago(r["start"], date.fromisoformat(run["start"][:10]))) <= 45]
    # Der Abstand zum Üblichen bleibt klein, sonst gälte ein geplanter 10er neben 8 km langen Intervallen als locker.
    if run["duration"] >= LONG_SECONDS and run["distance"] >= max(LONG_METERS, 1.15 * median(recent)):
        return "long"
    return "easy"


def intensity(run: dict, hr_max: float) -> tuple[int, int, int]:
    """Sekunden locker (bis 80 % HFmax), mittel und hart (ab 87 %).

    Eigene Grenzen statt der Garmin-Zonen: deren Standard zählt schon ruhiges Laufen als Zone 3.
    """
    low = sum(h <= 0.80 * hr_max for h in run["beats"]) * DT
    high = sum(h >= 0.87 * hr_max for h in run["beats"]) * DT
    return low, len(run["beats"]) * DT - low - high, high


def is_hard(run: dict, hr_max: float | None) -> bool:
    return run["label"] in ("4x4", "intervals", "tempo") or bool(hr_max) and intensity(run, hr_max)[2] > 720


def hr_speed_model(runs, hr_max: float, today: date, days: int = 70) -> dict | None:
    """Gerade Puls = a + b·Tempo; verlängert bis HFmax ergibt sie das Tempo bei VO2max."""
    points = [
        {"speed": s, "hr": h, "date": r["start"][:10], "id": r["id"], "w": 0.5 ** (days_ago(r["start"], today) / 30)}
        for r in runs if r["reliable"] and 0 <= days_ago(r["start"], today) <= days
        for s, h in r["steady"] if h > 0.55 * hr_max
    ]

    def fit(pts):
        w = sum(p["w"] for p in pts)
        mx = sum(p["w"] * p["speed"] for p in pts) / w
        my = sum(p["w"] * p["hr"] for p in pts) / w
        sxx = sum(p["w"] * (p["speed"] - mx) ** 2 for p in pts)
        if sxx == 0:
            return None
        b = sum(p["w"] * (p["speed"] - mx) * (p["hr"] - my) for p in pts) / sxx
        return my - b * mx, b

    if len(points) < 15:
        return None
    line = fit(points)
    if not line:
        return None
    err = [abs(p["hr"] - line[0] - line[1] * p["speed"]) for p in points]
    limit = 2.5 * mean(err)
    kept = [p for p, e in zip(points, err) if e <= limit]
    line = fit(kept)
    if not line or line[1] <= 5:
        return None
    a, b = line
    speeds = sorted(p["speed"] for p in kept)
    spread = speeds[int(len(speeds) * 0.95)] - speeds[int(len(speeds) * 0.05)]
    top = max(p["hr"] for p in kept) / hr_max
    # Ohne genug Tempo-Spanne wäre die Verlängerung bis HFmax geraten.
    usable = spread >= 0.45 and top >= 0.80
    return {
        "a": a, "b": b, "usable": usable, "speed_max": (hr_max - a) / b,
        "points": [{k: p[k] for k in ("speed", "hr", "date", "id")} for p in kept],
        "error": mean(abs(p["hr"] - a - b * p["speed"]) for p in kept),
    }


def best_vdot(runs, hr_max: float, today: date, days: int = 90) -> dict | None:
    best = None
    for r in runs:
        if not r["reliable"] or not 0 <= days_ago(r["start"], today) <= days:
            continue
        for e in r["efforts"]:
            value = phys.vdot(e["speed"] * e["seconds"], e["seconds"])
            if best is None or value > best["vdot"]:
                share = e["hr"] / hr_max if e["hr"] else 0
                needed = 0.92 if e["seconds"] <= 1200 else 0.90 if e["seconds"] <= 2400 else 0.88
                best = {"vdot": value, "date": r["start"][:10], "id": r["id"], "all_out": share >= needed, **e}
    return best
