"""Geplant gegen gelaufen: kurzes Urteil zu einem Lauf."""

from datetime import date
from statistics import median

HARD_LABELS = ("4x4", "intervals", "tempo")
LOOSE = ("easy", "long")


def find_plan(run: dict, runs: list[dict], plans: dict[str, dict | None]) -> dict | None:
    """Was für diesen Lauf geplant war. Am selben Tag, sonst dieselbe Art höchstens zwei Tage daneben."""
    day = run["start"][:10]
    same_day = [r for r in runs if r["start"][:10] == day]
    if run is not max(same_day, key=lambda r: r["distance"]):
        return None  # Ein- oder Auslaufen getrennt aufgezeichnet
    if plans.get(day):
        return plans[day]
    ran = {r["start"][:10] for r in runs}
    near = []
    for other, workout in plans.items():
        gap = abs((date.fromisoformat(other) - date.fromisoformat(day)).days)
        if workout and 0 < gap <= 2 and other not in ran and (workout["kind"] in LOOSE) == (run["label"] not in HARD_LABELS):
            near.append((gap, other, workout))
    return min(near, key=lambda x: x[:2])[2] if near else None


def review(run: dict, plan: dict) -> dict:
    """``rows``: Wert, geplanter Bereich und Zustand für die Skalen. Tempo steht als Geschwindigkeit, damit schneller rechts liegt."""
    kind, rows = plan["kind"], []
    step = plan["steps"][1 if plan.get("reps") else 0]
    slow, fast = (1000 / max(step["pace"]), 1000 / min(step["pace"]))
    iv = run["intervals"]

    def row(key, value, low, high, state):
        rows.append({"key": key, "value": value, "range": [low, high], "state": state})

    def result(title, text=""):
        return {"title": title, "text": text, "rows": rows, "planned": plan["title"]}

    if kind == "event":
        row("speed", run["speed"], slow, fast, "good" if run["speed"] >= slow * 0.995 else "warn")
        return result("Ziel erreicht" if run["speed"] >= slow * 0.995 else "Geschafft", "")

    if kind in LOOSE:
        if iv:
            return result("Anders als geplant", f"Geplant war: {plan['title']}.")
        km, want = run["distance"] / 1000, plan["km"]
        row("km", km, want * 0.85, want * 1.2, "good" if 0.85 * want <= km <= 1.2 * want else "warn")
        quick = run["reliable"] and run["speed"] > fast * 1.02
        if run["reliable"]:
            row("speed", run["speed"], slow, fast, "warn" if quick else "good")
        over = (run["avg_hr"] or 0) - step["hr"][1] if step["hr"] else 0
        if run["avg_hr"] and step["hr"]:
            row("hr", run["avg_hr"], *step["hr"], "bad" if over > 10 else "warn" if over > 2 else "good")
        if over > 2:
            return result("Puls zu hoch", "Nächstes Mal langsamer.")
        if quick:
            return result("Schneller als geplant", "Der Puls blieb trotzdem niedrig." if run["avg_hr"] else "Nächstes Mal langsamer.")
        if km < 0.85 * want:
            return result("Kürzer als geplant")
        if km > 1.2 * want:
            return result("Weiter als geplant", "Gönn dir danach Ruhe.")
        return result("Genau nach Plan")

    if not iv:
        if kind == "4x4" or run["label"] not in HARD_LABELS:
            return result("Anders als geplant", f"Geplant war: {plan['title']}.")
        return result("Tempo gelaufen", "Die Abschnitte waren nicht zu erkennen.")
    count = int(plan["reps"].split(" ")[0])
    if run["reliable"]:
        row("speed", iv["speed"], slow * 0.98, fast * 1.03, "good" if slow * 0.98 <= iv["speed"] <= fast * 1.03 else "warn")
    peaks = [r["hr_peak"] for r in iv["reps"][1:] if r["hr_peak"]]
    peak = median(peaks) if peaks else None
    low, high = step["hr"]
    if peak:
        row("hr", peak, low, high, "good" if low - 2 <= peak <= high + 2 else "warn")
    if len(iv["reps"]) < count:
        return result(f"{len(iv['reps'])} von {count} geschafft", "Nächstes Mal langsamer beginnen.")
    if peak and peak > high + 2:
        return result("Puls zu hoch", "Nächstes Mal etwas langsamer.")
    if iv["fade"] > 0.025:
        return result("Hinten langsamer geworden", "Gleichmäßiger einteilen.")
    if peak and peak < low - 2:
        return result("Da geht noch mehr", "Der Puls blieb unter dem Ziel.")
    if run["reliable"] and iv["speed"] < slow * 0.98:
        return result("Langsamer als geplant")
    return result("Genau nach Plan")
