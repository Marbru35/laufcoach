"""Schuhe und ihre Kilometer. Sie werden in Laufcoach gepflegt und liegen in der Datenbank unter ``shoes``."""


def usual_shoe(day: str, shoes: list[dict]) -> int | None:
    """Ohne eigene Angabe zählt ein Lauf zum neuesten Paar, das an dem Tag in Benutzung war."""
    worn = [s for s in shoes if s["since"] <= day[:10] and (not s["until"] or day[:10] <= s["until"])]
    return max(worn, key=lambda s: (s["since"], s["id"]))["id"] if worn else None


def shoe_of(run: dict, shoes: list[dict], notes: dict[int, dict]) -> int | None:
    chosen = notes.get(run["id"], {}).get("shoe")
    return chosen if any(s["id"] == chosen for s in shoes) else usual_shoe(run["start"], shoes)


def with_km(shoes: list[dict], runs: list[dict], notes: dict[int, dict]) -> list[dict]:
    total = {s["id"]: s["start_km"] for s in shoes}
    for r in runs:
        pair = shoe_of(r, shoes, notes)
        if pair is not None:
            total[pair] += (r["distance"] or 0) / 1000
    return sorted(({**s, "km": total[s["id"]]} for s in shoes), key=lambda s: (bool(s["until"]), s["since"]), reverse=False)
