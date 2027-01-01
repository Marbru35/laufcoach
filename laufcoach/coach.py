"""Trainingsempfehlungen aus den eigenen Daten. Jede Zahl wird mit Begründung ausgegeben."""

from datetime import date, timedelta
from itertools import combinations, permutations
from math import ceil, exp
from statistics import fmean as mean, median, pstdev

from . import analysis as an
from . import physiology as phys

WEEKDAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"]


def pct(share: float) -> str:
    return f"{share * 100:.0f} %"


# ---------------------------------------------------------------- 4x4-Tempo

def adjust_4x4(run: dict, hr_max: float) -> dict:
    """Tempo der letzten 4x4 anhand von Puls und Tempoverlust korrigieren."""
    iv = run["intervals"]
    peaks = [r["hr_peak"] for r in iv["reps"][1:] if r["hr_peak"]]
    share = median(peaks) / hr_max if peaks else None
    change, reasons = 0.0, []
    if share is None:
        reasons.append("kein Puls aufgezeichnet, Tempo beibehalten")
    elif share < 0.915:
        change = min(0.04, (0.93 - share) * 1.0)
        reasons.append(f"Puls erreichte nur {pct(share)} HFmax, da geht mehr")
    elif share > 0.955:
        change = max(-0.04, (0.94 - share) * 1.0)
        reasons.append(f"Puls stieg auf {pct(share)} HFmax, das war zu hart")
    elif share > 0.945:
        reasons.append(f"Puls lag mit {pct(share)} HFmax am oberen Rand, Tempo halten")
    else:
        change = 0.005
        reasons.append(f"Puls lag mit {pct(share)} HFmax im Zielbereich")
    if iv["fade"] > 0.025:
        change = min(change, 0.0) - min(0.02, iv["fade"] / 2)
        reasons.append(f"du wurdest hinten {pct(iv['fade'])} langsamer")
    if len(iv["reps"]) < 4:
        change = min(change, 0.0) - 0.015
        reasons.append(f"nur {len(iv['reps'])} Wiederholungen geschafft")
    return {"speed": iv["speed"] * (1 + change), "change": change, "hr_share": share, "why": "; ".join(reasons)}


def pace_4x4(runs, hr_max: float, vo2max: float | None, today: date) -> dict | None:
    evidence = []

    sessions = [
        r for r in runs
        if r["intervals"] and r["intervals"]["is_4x4"] and r["reliable"] and 0 <= an.days_ago(r["start"], today) <= 56
    ]
    if sessions:
        rated = [(adjust_4x4(r, hr_max), 3 * exp(-an.days_ago(r["start"], today) / 21)) for r in sessions]
        total = sum(w for _, w in rated)
        evidence.append({
            "key": "sessions", "title": "Deine letzten 4x4",
            "speed": sum(a["speed"] * w for a, w in rated) / total, "weight": min(4.0, total),
            "text": f"Letzte Einheit ({fmt_day(sessions[-1]['start'])}) in {phys.fmt_pace(sessions[-1]['intervals']['speed'])}/km: "
                    + rated[-1][0]["why"] + ".",
        })

    model = an.hr_speed_model(runs, hr_max, today)
    if model and model["usable"]:
        evidence.append({
            "key": "hr_model", "title": "Puls-Tempo-Verhältnis",
            "speed": model["speed_max"] * phys.SHARE_4X4, "weight": 1.5,
            "text": f"{len(model['points'])} gleichmäßige Abschnitte aus 10 Wochen, verlängert bis HFmax.",
        })

    if vo2max:
        evidence.append({
            "key": "vo2max", "title": "Garmin VO2max",
            "speed": phys.speed_at_vo2(vo2max) * phys.SHARE_4X4, "weight": 1.0,
            "text": f"95 % des Tempos bei VO2max {vo2max:.1f}.".replace(".", ",", 1),
        })

    best = an.best_vdot(runs, hr_max, today)
    if best:
        speed = phys.speed_at_vo2(best["vdot"]) * phys.SHARE_4X4
        minutes = best["seconds"] // 60
        base = f"{minutes} min in {phys.fmt_pace(best['speed'])}/km am {fmt_day(best['date'])}"
        if best["all_out"]:
            evidence.append({"key": "best", "title": "Bestleistung (90 Tage)", "speed": speed, "weight": 1.0,
                             "text": base + "."})
        else:
            evidence.append({"key": "best", "title": "Bestleistung (90 Tage)", "speed": speed, "weight": 0.0,
                             "text": base + ", Puls nicht am Limit. Zählt nur als Untergrenze."})

    voting = [e for e in evidence if e["weight"] > 0]
    if not voting:
        return None
    total = sum(e["weight"] for e in voting)
    speed = sum(e["speed"] * e["weight"] for e in voting) / total
    if best:
        speed = max(speed, phys.speed_at_vo2(best["vdot"]) * phys.SHARE_4X4 * (1 if best["all_out"] else 0.98))
    if sessions and an.days_ago(sessions[-1]["start"], today) <= 28:
        # Was du zuletzt wirklich gelaufen bist, begrenzt die Schätzwerte
        last = adjust_4x4(sessions[-1], hr_max)
        headroom = 1.01 if (last["hr_share"] or 0) <= 0.945 else 1.0
        speed = min(last["speed"] * headroom, max(last["speed"] * 0.97, speed))

    paces = [phys.pace(e["speed"]) for e in voting]
    disagreement = max(paces) - min(paces)
    half = min(10.0, max(4.0, disagreement / 4))
    if sessions and len(voting) >= 2 and disagreement <= 20:
        confidence = "hoch"
    elif len(voting) >= 2 and disagreement <= 35:
        confidence = "mittel"
    else:
        confidence = "niedrig"
    p = phys.pace(speed)
    return {
        "speed": speed, "pace": p, "pace_fast": p - half, "pace_slow": p + half, "confidence": confidence,
        "evidence": [{**e, "pace": phys.pace(e["speed"]), "share": e["weight"] / total} for e in evidence],
        "model": model,
        "sessions": [
            {
                "id": r["id"], "date": r["start"][:10], "pace": phys.pace(r["intervals"]["speed"]),
                "fade": r["intervals"]["fade"], "count": len(r["intervals"]["reps"]),
                "hr_share": adjust_4x4(r, hr_max)["hr_share"], "why": adjust_4x4(r, hr_max)["why"],
                "reps": [phys.pace(x["speed"]) for x in r["intervals"]["reps"]],
            }
            for r in reversed(sessions)
        ],
    }


def pace_zones(speed_4x4: float, hr_max: float) -> list[dict]:
    vmax = speed_4x4 / phys.SHARE_4X4
    vo2 = phys.vo2_at(vmax)

    def at(share):
        return phys.pace(phys.speed_at_vo2(vo2 * share))

    def row(key, name, slow, fast, lo, hi, use):
        return {"key": key, "name": name, "pace_slow": slow, "pace_fast": fast,
                "hr_low": round(lo * hr_max) if lo else None, "hr_high": round(hi * hr_max) if hi else None, "use": use}

    p4 = phys.pace(speed_4x4)
    return [
        row("easy", "Locker", at(0.60), at(0.72), 0.65, 0.78, "Unterhalten möglich"),
        row("steady", "Zügig", at(0.76), at(0.82), 0.79, 0.85, "Etwa Marathontempo"),
        row("threshold", "Schwelle", at(0.85), at(0.89), 0.86, 0.90, "3 x 10 min, 2 min Pause"),
        row("4x4", "4x4", p4 + 5, p4 - 5, *phys.HR_4X4, "4 x 4 min, 3 min Pause"),
        row("short", "Kurze Intervalle", phys.pace(vmax * 1.03), phys.pace(vmax * 1.07), None, None,
            "10 x 1 min, 1 min Pause"),
    ]


# ---------------------------------------------------------------- Belastung & Erholung

def activity_load(a: dict, hr_max: float | None) -> float:
    if a["load"]:
        return a["load"]
    share = (a["avg_hr"] or 0) / hr_max if hr_max else 0
    return (a["duration"] or 0) / 60 * (0.5 + 4 * max(0.0, share - 0.5))


def training_load(activities, hr_max, today: date) -> dict:
    def total(first, last):
        return sum(activity_load(a, hr_max) for a in activities if first <= an.days_ago(a["start"], today) <= last)

    acute, chronic = total(0, 6), total(0, 27) / 4
    active_weeks = sum(1 for w in range(4) if total(7 * w, 7 * w + 6) > 0)
    ratio = acute / chronic if chronic > 0 and active_weeks >= 3 else None
    return {"acute": round(acute), "chronic": round(chronic), "ratio": ratio}


def assess_readiness(daily: list[dict], runs, load: dict, today: date) -> dict:
    by_day = {d["date"]: d for d in daily}
    # Werte von heute; hat die Uhr noch nicht synchronisiert, die von gestern
    current = next((by_day[k] for k in (today.isoformat(), (today - timedelta(1)).isoformat())
                    if k in by_day and (by_day[k]["sleep_s"] or by_day[k]["hrv"] or by_day[k]["readiness"])), None)
    factors = []

    def add(key, state, text):
        factors.append({"key": key, "state": state, "text": text})

    if current:
        past = [d for d in daily if d["date"] < current["date"]
                and an.days_ago(d["date"], today) <= 42]
        rhr = [d["rhr"] for d in past if d["rhr"]]
        if current["rhr"] and len(rhr) >= 7:
            diff = current["rhr"] - median(rhr)
            state = "bad" if diff >= 7 else "warn" if diff >= 4 else "good"
            add("rhr", state, f"Ruhepuls {current['rhr']:.0f}, "
                + ("wie gewohnt" if abs(diff) < 2 else f"{abs(diff):.0f} {'über' if diff > 0 else 'unter'} deinem Normalwert"))
        hrv = [d["hrv"] for d in past if d["hrv"]]
        if current["hrv"] and (current["hrv_low"] or len(hrv) >= 14):
            low = current["hrv_low"] or mean(hrv) - pstdev(hrv)
            state = "good" if current["hrv"] >= low * 0.97 else "warn" if current["hrv"] >= low * 0.85 else "bad"
            add("hrv", state, f"HRV {current['hrv']:.0f} ms, "
                + ("im normalen Bereich" if state == "good" else f"unter deinem Normalbereich (ab {low:.0f} ms)"))
        if current["sleep_s"]:
            hours, score = current["sleep_s"] / 3600, current["sleep_score"]
            poor = (score is not None and score < 50) or hours < 5
            weak = (score is not None and score < 65) or hours < 6.25
            add("sleep", "bad" if poor else "warn" if weak else "good",
                f"Schlaf {int(hours)} h {round(hours % 1 * 60):02d} min" + (f", Score {score:.0f}" if score else ""))
        if current["readiness"] is not None:
            r = current["readiness"]
            add("readiness", "good" if r >= 50 else "warn" if r >= 25 else "bad", f"Trainingsbereitschaft laut Garmin {r:.0f} von 100")

    if load["ratio"] is not None:
        r = load["ratio"]
        add("load", "bad" if r > 1.6 else "warn" if r > 1.35 else "good",
            f"Belastung der letzten 7 Tage {pct(abs(r - 1))} {'über' if r >= 1 else 'unter'} deinem 4-Wochen-Schnitt")
    hard = [r for r in runs if r["hard"] and an.days_ago(r["start"], today) >= 0]
    since = an.days_ago(hard[-1]["start"], today) if hard else None
    if since is not None and since <= 7:
        when = {0: "heute", 1: "gestern"}.get(since, f"vor {since} Tagen")
        add("hard", "warn" if since <= 1 else "good", f"Letzte harte Einheit {when}")

    bad = sum(f["state"] == "bad" for f in factors)
    warn = sum(f["state"] == "warn" for f in factors)
    level = "red" if bad >= 2 or (bad and warn >= 2) else "yellow" if bad or warn else "green"
    return {"level": level, "factors": factors, "date": current["date"] if current else None,
            "days_since_hard": since}


# ---------------------------------------------------------------- Wochenplan

def week_stats(runs, today: date) -> dict:
    weeks = [[r for r in runs if 7 * w <= an.days_ago(r["start"], today) <= 7 * w + 6] for w in range(6)]
    km = [sum(r["distance"] for r in w) / 1000 for w in weeks]  # km[0] = letzte 7 Tage
    return {"km": km, "usual_km": mean(km[:4]) if any(km[:4]) else 0}


def fmt_day(day: str) -> str:
    d = date.fromisoformat(day[:10])
    return f"{d.day}.{d.month}."


def fmt_range(slow: float, fast: float) -> str:
    def p(s):
        s = round(s)
        return f"{s // 60}:{s % 60:02d}"
    return f"{p(fast)}–{p(slow)}"


# Wozu die Einheit gut ist und worauf es dabei ankommt
AIMS = {"4x4": "Hebt die VO2max", "threshold": "Mehr Tempo auf Dauer", "long": "Stärkt die Ausdauerbasis",
        "easy": "Kilometer ohne Ermüdung"}
TIPS = {
    "4x4": ["Anfangs nach Tempo laufen, der Puls kommt später.", "Alle vier gleich schnell laufen.", "In den Pausen traben, nicht stehen."],
    "threshold": ["Hart, aber kontrolliert.", "Kurze Sätze sollten noch gehen."],
    "long": ["Langsam anfangen.", "Immer so locker, dass du reden kannst."],
    "easy": ["Immer so locker, dass du reden kannst.", "Im Zweifel langsamer."],
}


def build_workout(kind: str, km: float, zones: dict, hr_max: float) -> dict:
    """Konkrete Einheit mit Schritten; Tempo in s/km, Puls in Schlägen. ``profile``: Abschnitte als (Art, Minuten)."""
    about = {"kind": kind, "aim": AIMS[kind], "tips": TIPS[kind]}
    easy = zones["easy"]

    def step(name, amount, zone=None, hr=None):
        return {"name": name, "amount": amount, "pace": [zone["pace_slow"], zone["pace_fast"]] if zone else None, "hr": hr}

    def hr_of(z):
        return [z["hr_low"], z["hr_high"]] if z["hr_low"] else None

    easy_speed = 2000 / (easy["pace_slow"] + easy["pace_fast"])
    if kind == "4x4":
        z = zones["4x4"]
        fast = 2000 / (z["pace_slow"] + z["pace_fast"])
        meters = 1500 * easy_speed + 4 * 240 * fast + 540 * easy_speed * 0.9
        return {
            **about, "title": "4x4 Intervalle", "km": meters / 1000, "minutes": 50,
            "profile": [("easy", 15), *[("hard", 4), ("rest", 3)] * 3, ("hard", 4), ("easy", 10)],
            "steps": [step("Einlaufen", "15 min", easy, hr_of(easy)),
                      step("4 x schnell", "4 min", z, hr_of(z)),
                      step("Traben", "3 min", None, [round(0.65 * hr_max), round(0.75 * hr_max)]),
                      step("Auslaufen", "10 min", easy, hr_of(easy))],
        }
    if kind == "threshold":
        z = zones["threshold"]
        fast = 2000 / (z["pace_slow"] + z["pace_fast"])
        meters = 1500 * easy_speed + 1800 * fast + 240 * easy_speed * 0.9
        return {
            **about, "title": "Schwelle 3 x 10 min", "km": meters / 1000, "minutes": 59,
            "profile": [("easy", 15), *[("hard", 10), ("rest", 2)] * 2, ("hard", 10), ("easy", 10)],
            "steps": [step("Einlaufen", "15 min", easy, hr_of(easy)),
                      step("3 x zügig", "10 min", z, hr_of(z)),
                      step("Traben", "2 min"),
                      step("Auslaufen", "10 min", easy, hr_of(easy))],
        }
    km = max(3.0, round(km * 2) / 2)
    if km * 1000 / easy_speed >= 5400:
        about["tips"] = [*about["tips"], "Trinken mitnehmen."]
    return {
        **about, "title": "Langer Lauf" if kind == "long" else "Lockerer Lauf", "km": km,
        "minutes": round(km * 1000 / easy_speed / 60),
        "steps": [step("Gleichmäßig locker", f"{km:g} km".replace(".", ","), easy, hr_of(easy))],
    }


def choose_sessions(count: int, readiness: str, runs, today: date) -> list[str]:
    """Feste Bausteine sind 4x4 (VO2max) und langer Lauf (Ausdauerbasis), der Rest ist locker."""
    hard_count = 0 if count < 2 else 1 if count < 4 else 2
    if readiness == "red":
        hard_count = min(hard_count, 1)
    recent = {k: min((an.days_ago(r["start"], today) for r in runs if r["label"] in names), default=999)
              for k, names in {"4x4": ("4x4", "intervals"), "threshold": ("tempo",)}.items()}
    # Eine harte Einheit: 4x4. Bei zweien kommt zuerst dran, was länger her ist.
    order = ["4x4", "threshold"] if hard_count < 2 or recent["4x4"] >= recent["threshold"] else ["threshold", "4x4"]
    sessions = order[:hard_count]
    if count >= 2:
        sessions.append("long")
    return sessions + ["easy"] * (count - len(sessions))


def schedule(sessions: list[str], readiness: dict, runs, long_day: int, today: date) -> dict[int, str]:
    """Verteilt die Einheiten auf die nächsten 7 Tage (0 = heute): alle Möglichkeiten bewerten."""
    ran = {-an.days_ago(r["start"], today) for r in runs if 0 <= an.days_ago(r["start"], today) <= 3}
    since = readiness["days_since_hard"]
    last_hard = -since if since is not None else -99
    best, best_cost = {}, None
    last_long = max((-an.days_ago(r["start"], today) for r in runs if r["label"] == "long" and r["start"][:10] <= today.isoformat()), default=-99)
    orders = sorted(set(permutations(sessions)))  # sortiert, damit bei Gleichstand immer derselbe Plan gewinnt
    for days in combinations(range(7), len(sessions)):
        for order in orders:
            plan = dict(zip(days, order))
            hard = [last_hard] + [d for d, k in plan.items() if k in ("4x4", "threshold")]
            taxing = sorted(hard + [last_long] + [d for d, k in plan.items() if k == "long"])
            cost = 0.0
            if 0 in ran and 0 in plan:
                cost += 500
            for a, b in zip(hard, hard[1:]):
                cost += 100 if b - a < 2 else 15 if b - a < 3 else 0
            for a, b in zip(taxing, taxing[1:]):
                cost += 60 if b - a < 2 else 0
            busy = sorted(ran | set(days))
            for a, b in zip(busy, busy[1:]):
                cost += 6 if b - a == 1 else 0
                cost += 4 * max(0, b - a - 3)
            for a, b, c in zip(busy, busy[1:], busy[2:]):
                cost += 12 if c - a == 2 else 0
            if readiness["level"] == "red":
                cost += (80 if 0 in plan else 0) + (100 if plan.get(1) in ("4x4", "threshold") else 0)
            elif readiness["level"] == "yellow" and plan.get(0) in ("4x4", "threshold", "long"):
                cost += 70
            for d, k in plan.items():
                if k == "long":
                    cost += 10 * min((((today + timedelta(d)).weekday() - long_day) % 7),
                                     ((long_day - (today + timedelta(d)).weekday()) % 7))
                if k in ("4x4", "threshold"):
                    cost += d * 0.5 + (1 if k == "threshold" and sessions.index(k) else 0)
            if best_cost is None or cost < best_cost:
                best, best_cost = plan, cost
    return best


def plan_week(runs, zones: list[dict], readiness: dict, load: dict, settings: dict, hr_max: float, today: date) -> dict:
    stats = week_stats(runs, today)
    count = settings.get("runs_per_week") or 3
    usual = stats["usual_km"] or count * 5
    rising = stats["km"][0] > stats["km"][1] * 1.05 > stats["km"][2] * 1.10 > 0 and stats["km"][2] > stats["km"][3] * 1.05
    if readiness["level"] == "red" or (load["ratio"] or 1) > 1.5:
        target, note = usual * 0.75, "Weniger Umfang, du bist ermüdet."
    elif rising:
        target, note = usual * 0.8, "Entlastungswoche"
    else:
        target, note = usual * 1.05, ""

    by_key = {z["key"]: z for z in zones}
    sessions = choose_sessions(count, readiness["level"], runs, today)
    slots = schedule(sessions, readiness, runs, settings["long_run_day"], today)
    hard_km = sum(build_workout(k, 0, by_key, hr_max)["km"] for k in sessions if k in ("4x4", "threshold"))
    rest = max(target - hard_km, 0)
    easies, has_long = sessions.count("easy"), "long" in sessions
    month = [r for r in runs if 0 <= an.days_ago(r["start"], today) <= 30]
    long_runs = [r["distance"] / 1000 for r in month if r["label"] == "long"]
    longest = max((r["distance"] / 1000 for r in month), default=8.0)
    # Langsam steigern: Ab 10 % über dem längsten Lauf der letzten 30 Tage steigt das Verletzungsrisiko
    # (Frandsen u. a. 2025, 5.200 Läufer). Dazu nie mehr als gut die Hälfte des Umfangs in einem Lauf.
    safe = longest * 1.1
    wish = min(median(long_runs) * 1.03, safe) if long_runs else safe
    # Untergrenze: über 10 km und eine Stunde, auch am schnellen Ende des lockeren Tempos (auf halbe km aufgerundet)
    long_min = ceil(max(an.LONG_METERS + 500, an.LONG_SECONDS * 1000 / by_key["easy"]["pace_fast"]) / 500) / 2
    fitting = min(wish, target * (0.55 if easies < 2 else 0.42))
    long_km = max(long_min, fitting) if has_long else 0
    easy_km = max(4.0 if target >= 15 else 3.0, min(12.0, (rest - long_km) / easies)) if easies else 0

    days = []
    for d in range(7):
        day = today + timedelta(d)
        kind = slots.get(d)
        workout = build_workout(kind, long_km if kind == "long" else easy_km, by_key, hr_max) if kind else None
        if kind == "long" and workout["km"] > safe + 0.5:
            workout["tips"] = [f"Weiter als zuletzt ({longest:.1f} km). Bei Beschwerden abkürzen.".replace(".", ",", 1), *workout["tips"]]
        done = [r["id"] for r in runs if r["start"][:10] == day.isoformat()] if d == 0 else []
        days.append({"date": day.isoformat(), "weekday": WEEKDAYS[day.weekday()], "workout": workout, "done": bool(done)})
    km = sum(d["workout"]["km"] for d in days if d["workout"])
    if long_km - fitting >= 1 and km > max(target, stats["usual_km"]) * 1.1:
        note = "Mehr Umfang als sonst durch den langen Lauf."
    return {"days": days, "km": km, "usual_km": stats["usual_km"], "runs": count, "note": note}


def explain_next(day: dict, readiness: dict, plan: dict, today: date) -> str:
    kind, delta = day["workout"]["kind"], (date.fromisoformat(day["date"]) - today).days
    if kind in ("4x4", "threshold"):
        if delta == 0:
            return "Du bist erholt genug dafür."
        if readiness["level"] != "green":
            return "Erst erholen, dann hart trainieren."
        return "Genug Abstand zur letzten Belastung."
    if kind == "long":
        return "Dein längster Lauf der Woche, bewusst locker."
    if readiness["level"] != "green":
        return "Locker, weil du nicht ganz erholt bist."
    if (readiness["days_since_hard"] or 9) <= 2:
        return "Locker, die letzte harte Einheit ist noch frisch."
    return "Locker, damit du ausgeruht ins nächste harte Training gehst."


# ---------------------------------------------------------------- Auffälligkeiten

def insights(runs, daily, hr_max, today: date) -> list[dict]:
    out = []

    def add(state, title, text):
        out.append({"state": state, "title": title, "text": text})

    month = [r for r in runs if 0 <= an.days_ago(r["start"], today) <= 28]
    seconds = [sum(x) for x in zip(*(an.intensity(r, hr_max) for r in month))] if hr_max and month else [0]
    if sum(seconds) > 3600:
        low, mid, high = (x / sum(seconds) for x in seconds)
        split = f"{pct(low)} locker, {pct(mid)} mittel, {pct(high)} hart"
        if low < 0.65:
            add("warn", "Lockere Läufe sind zu schnell", split + ". Ziel: 75–80 % locker")
        elif high < 0.04:
            add("warn", "Es fehlt ein harter Reiz", split + ". Ziel: 1 x 4x4 pro Woche")
        else:
            add("good", "Gute Mischung", split)

    if hr_max:
        def easy_speed(first, last):
            pts = [(s, h) for r in runs if r["reliable"] and first <= an.days_ago(r["start"], today) <= last
                   for s, h in r["steady"] if 0.66 * hr_max <= h <= 0.82 * hr_max]
            return mean(s * (0.75 * hr_max) / h for s, h in pts) if len(pts) >= 10 else None
        now, before = easy_speed(0, 27), easy_speed(56, 97)
        if now and before:
            diff = phys.pace(before) - phys.pace(now)
            hr = round(0.75 * hr_max)
            if diff >= 4:
                add("good", "Du wirst effizienter", f"Puls {hr}: {phys.fmt_pace(now)}/km, vor 3 Monaten {phys.fmt_pace(before)}")
            elif diff <= -6:
                add("warn", "Langsamer bei gleichem Puls", f"Puls {hr}: {phys.fmt_pace(now)}/km, vor 3 Monaten {phys.fmt_pace(before)}")

    sleep = [d["sleep_s"] / 3600 for d in daily if d["sleep_s"] and an.days_ago(d["date"], today) <= 13]
    if len(sleep) >= 7:
        avg = mean(sleep)
        if avg < 6.75:
            add("warn", "Zu wenig Schlaf", f"{int(avg)} h {round(avg % 1 * 60):02d} im Schnitt. Ziel: 7 h")

    vo2 = [(an.days_ago(d["date"], today), d["vo2max"]) for d in daily if d["vo2max"]]
    recent, old = [v for a, v in vo2 if a <= 21], [v for a, v in vo2 if 75 <= a <= 110]
    if recent and old and abs(mean(recent) - mean(old)) >= 0.7:
        up = mean(recent) > mean(old)
        add("good" if up else "warn", f"VO2max {'steigt' if up else 'sinkt'}",
            f"Von {mean(old):.1f} auf {mean(recent):.1f}".replace(".", ",") + " in 3 Monaten")
    return out


# ---------------------------------------------------------------- alles zusammen

def build(activities, details, daily, settings, profile, today: date) -> dict:
    runs = an.summarize_runs(activities, details)
    hr = an.estimate_hr_max(runs, settings, profile, today)
    hr_max = hr["value"] if hr else None
    for r in runs:
        r["label"] = an.label_run(r, runs, hr_max)
        r["hard"] = an.is_hard(r, hr_max)
    load = training_load(activities, hr_max, today)
    readiness = assess_readiness(daily, runs, load, today)
    vo2max = next((d["vo2max"] for d in reversed(daily) if d["vo2max"] and an.days_ago(d["date"], today) <= 60), None)
    result = {"runs": runs, "hr_max": hr, "load": load, "readiness": readiness, "vo2max": vo2max,
              "intervals": None, "zones": [], "plan": None, "next": None, "insights": [], "races": []}
    target = pace_4x4(runs, hr_max, vo2max, today) if hr_max else None
    result["insights"] = insights(runs, daily, hr_max, today)
    if not target:
        return result
    zones = pace_zones(target["speed"], hr_max)
    for z in zones:
        if z["key"] == "4x4":
            z["pace_slow"], z["pace_fast"] = target["pace_slow"], target["pace_fast"]
    plan = plan_week(runs, zones, readiness, load, settings, hr_max, today)
    upcoming = next((d for d in plan["days"] if d["workout"]), None)
    result.update(intervals=target, zones=zones, plan=plan)
    if upcoming:
        result["next"] = {**upcoming, "why": explain_next(upcoming, readiness, plan, today)}
    vd = phys.vo2_at(target["speed"] / phys.SHARE_4X4)
    result["races"] = [{"name": n, "seconds": phys.race_time(vd, m)} for n, m in
                       (("5 km", 5000), ("10 km", 10000), ("Halbmarathon", 21097.5))]
    return result
