"""Erfundene Beispieldaten im Format der Garmin-Antworten.

``DemoGarmin`` ersetzt den echten Zugang, die Daten laufen also durch denselben Abruf- und
Auswertungscode wie echte.
"""

import math
import random
from datetime import date, datetime, timedelta

HR_MAX, HR_REST = 191, 52


def add_entries(db, today: date, settings: dict):
    """Erfundene eigene Angaben: Ziel, Schuhe, Gefühl und was an den letzten Lauftagen geplant war."""
    from . import coach

    def day(n):
        return (today + timedelta(n)).isoformat()

    db.set("goal", {"race": "21", "date": day(42 + (6 - today.weekday()) % 7), "seconds": 6000, "set": day(-40)})
    db.set("shoes", [{"id": 1, "name": "Alltagsschuh", "since": day(-210), "start_km": 0, "limit_km": 700, "until": None},
                     {"id": 2, "name": "Leichter Schuh", "since": day(-60), "start_km": 0, "limit_km": 500, "until": None}])
    runs, details, daily = db.activities(), db.details(), db.daily()
    for n, run in enumerate(reversed(runs[-12:])):
        quick = run["name"] in ("4x4 Intervalle", "Tempolauf")
        if n:
            db.save_note(run["id"], 3 if quick else 1 + n % 2, "", None if quick else 1)
    for run in runs[-4:]:
        then = run["start"][:10]
        past = coach.build([a for a in runs if a["start"] < then], details, [d for d in daily if d["date"] <= then], settings,
                           db.get("profile", {}), date.fromisoformat(then))
        kind = {"4x4 Intervalle": "4x4", "Langer Lauf": "long", "Lockerer Lauf": "easy"}.get(run["name"])
        db.save_plans({then: next((d["workout"] for d in past["plan"]["days"] if d["workout"] and d["workout"]["kind"] == kind), None)})


class DemoGarmin:
    def __init__(self, today: date, days: int = 365, seed: int = 7):
        self.today = today
        self.rng = random.Random(seed)
        self.start = today - timedelta(days)
        self.days = days
        self.runs = {}
        self._make_runs()

    def fitness(self, day: date) -> float:
        """Geschwindigkeit bei VO2max in m/s, steigt über das Jahr."""
        x = (day - self.start).days / self.days
        return 3.52 + 0.42 * x + 0.05 * math.sin(x * 14)

    # --- Läufe erzeugen ---
    def _make_runs(self):
        for i in range(self.days, 0, -1):
            day = self.today - timedelta(i)
            week = (self.days - i) // 7
            if week % 13 == 9 and day.weekday() != 6:  # ab und zu eine ruhige Woche
                continue
            kind = {1: "4x4" if week % 2 else "tempo", 3: "easy", 6: "long"}.get(day.weekday())
            if day.weekday() == 4 and week % 3 == 0:
                kind = "easy"
            if not kind or self.rng.random() < 0.08:
                continue
            if week < 12 and kind in ("4x4", "tempo"):
                kind = "easy"
            self._make_run(1000 + len(self.runs), day, kind, week)

    def _make_run(self, run_id, day, kind, week):
        vmax, rng = self.fitness(day), self.rng
        form = rng.gauss(1, 0.012)
        easy = vmax * 0.67
        if kind == "4x4":
            fast = vmax * rng.uniform(0.915, 0.945)
            parts = [(840, easy, "WARMUP")]
            for n in range(4):
                parts += [(240, fast * (1 - 0.006 * n), "INTERVAL"), (180, vmax * 0.52, "RECOVERY")]
            parts[-1] = (600, easy * 0.95, "COOLDOWN")
        elif kind == "tempo":
            parts = [(720, easy, "ACTIVE"), (1500, vmax * 0.855, "ACTIVE"), (600, easy, "ACTIVE")]
        elif kind == "long":
            parts = [(3900 + 60 * min(week, 40) + rng.randint(-300, 300), easy * 0.985, "ACTIVE")]
        else:
            parts = [(rng.randint(2100, 2900), easy * rng.uniform(0.97, 1.05), "ACTIVE")]

        dist, t, hr, v, samples, laps = 0.0, 0, 88.0, 0.0, [], []
        for seconds, speed, label in parts:
            d0, beats = dist, []
            for _ in range(int(seconds)):
                v += (speed * form - v) * 0.12
                drift = 1 + 0.018 * max(0, t - 1800) / 1800
                want = HR_REST + (HR_MAX - HR_REST) * min(0.985, (v / vmax) ** 1.02 * drift * 0.985 + 0.005)
                hr += (want - hr) * (0.022 if want > hr else 0.014)
                dist += max(0, v + rng.gauss(0, 0.05))
                beats.append(hr)
                if t % 4 == 0:
                    samples.append([t, dist, round(hr + rng.gauss(0, 0.8)), v, 260 + 6 * math.sin(dist / 700)])
                t += 1
            laps.append({"distance": dist - d0, "duration": float(seconds), "averageHR": sum(beats) / len(beats),
                         "maxHR": max(beats), "intensityType": label})
        beats = [s[2] for s in samples]
        zones = [0] * 5
        for b in beats:
            zones[min(4, max(0, int((b / HR_MAX - 0.5) * 10)))] += 4
        avg = sum(beats) / len(beats)
        name = {"4x4": "4x4 Intervalle", "tempo": "Tempolauf", "long": "Langer Lauf", "easy": "Lockerer Lauf"}[kind]
        share = (avg - HR_REST) / (HR_MAX - HR_REST)
        self.runs[run_id] = {
            "summary": {
                "activityId": run_id, "activityName": name, "activityType": {"typeKey": "running"},
                "startTimeLocal": f"{day.isoformat()} {8 if day.weekday() == 6 else 18}:{rng.randint(10, 50)}:00".replace(" 8", " 08"),
                "distance": dist, "duration": float(t), "movingDuration": float(t), "averageHR": avg, "maxHR": max(beats),
                "elevationGain": dist / 160, "averageRunningCadenceInStepsPerMinute": 158 + 12 * share, "calories": dist * 0.072,
                "activityTrainingLoad": t / 60 * share * 0.64 * math.exp(1.92 * share) * 1.35,
                **{f"hrTimeInZone_{i + 1}": z for i, z in enumerate(zones)},
            },
            "samples": samples, "laps": laps, "hard": kind in ("4x4", "tempo"), "day": day,
        }

    # --- Schnittstelle wie garminconnect.Garmin ---
    def _each_day(self, a: str, b: str):
        d, end = max(date.fromisoformat(a), self.start), min(date.fromisoformat(b), self.today)
        while d <= end:
            yield d, random.Random(d.toordinal())
            d += timedelta(1)

    def _strain(self, day: date) -> float:
        return sum(1 for r in self.runs.values() if r["hard"] and (day - r["day"]).days == 1)

    def _x(self, day: date) -> float:
        return (day - self.start).days / self.days

    def get_user_profile(self):
        return {"userData": {"birthDate": "1994-05-12"}}

    def get_heart_rate_zones(self):
        return [{"sport": "DEFAULT", "maxHeartRateUsed": HR_MAX}]

    def get_daily_summaries(self, a, b):
        out = []
        for d, r in self._each_day(a, b):
            rhr = round(56 - 5 * self._x(d) + 2 * self._strain(d) + r.gauss(0, 1.1))
            steps = max(1800, round(r.gauss(8200, 2300)))
            if d == self.today:
                steps = 3140
            out.append({"calendarDate": d.isoformat(), "restingHeartRate": rhr, "minHeartRate": rhr - 4, "maxHeartRate": 150 + r.randint(0, 30),
                        "totalSteps": steps, "dailyStepGoal": 8000, "totalKilocalories": 2100 + steps * 0.05,
                        "activeKilocalories": steps * 0.05, "averageStressLevel": round(r.gauss(31, 6)),
                        "bodyBatteryHighestValue": min(100, round(r.gauss(82, 9))), "bodyBatteryLowestValue": max(5, round(r.gauss(24, 8))),
                        "moderateIntensityMinutes": r.randint(0, 30), "vigorousIntensityMinutes": r.randint(0, 25)})
        return {"data": out}

    def get_sleep_daily(self, a, b):
        out = []
        for d, r in self._each_day(a, b):
            total = max(4.6, r.gauss(7.5 if d.weekday() > 4 else 6.95, 0.6)) * 3600
            deep, rem = total * r.uniform(0.13, 0.2), total * r.uniform(0.18, 0.25)
            out.append({"calendarDate": d.isoformat(), "values": {
                "totalSleepTimeInSeconds": round(total), "deepTime": round(deep), "remTime": round(rem),
                "lightTime": round(total - deep - rem), "awakeTime": round(r.uniform(300, 2400)),
                "sleepScore": max(35, min(96, round(74 + (total / 3600 - 7) * 13 + r.gauss(0, 4))))}})
        return out

    def get_hrv_data_range(self, a, b):
        out = []
        for d, r in self._each_day(a, b):
            mid = 54 + 7 * self._x(d)
            out.append({"calendarDate": d.isoformat(), "weeklyAvg": round(mid), "status": "BALANCED",
                        "lastNightAvg": round(mid - 4 * self._strain(d) + r.gauss(0, 3.6)),
                        "baseline": {"balancedLow": round(mid - 6), "balancedUpper": round(mid + 8)}})
        return {"hrvSummaries": out}

    def get_training_readiness_range(self, a, b):
        return [{"calendarDate": d.isoformat(), "timestamp": f"{d}T06:30:00", "inputContext": "AFTER_WAKEUP_RESET",
                 "score": max(12, min(98, round(72 - 24 * self._strain(d) + r.gauss(0, 9)))),
                 "recoveryTime": round(600 + 1500 * self._strain(d))} for d, r in self._each_day(a, b)]

    def get_max_metrics_range(self, a, b):
        from .physiology import vo2_at
        return [{"generic": {"calendarDate": d.isoformat(), "vo2MaxPreciseValue": round(vo2_at(self.fitness(d)) + 0.6, 1)}}
                for d, _ in self._each_day(a, b) if any(r["day"] == d for r in self.runs.values())]

    def get_body_composition(self, a, b):
        return {"dateWeightList": [
            {"calendarDate": d.isoformat(), "weight": (79.4 - 3.1 * self._x(d) + r.gauss(0, 0.35)) * 1000}
            for d, r in self._each_day(a, b) if d.weekday() in (0, 3)]}

    def get_activities_by_date(self, since):
        return [r["summary"] for r in self.runs.values() if r["day"].isoformat() >= since]

    def get_activity_details(self, run_id, maxchart=2000, maxpoly=0):
        keys = ["sumDuration", "sumDistance", "directHeartRate", "directGradeAdjustedSpeed", "directElevation"]
        return {"metricDescriptors": [{"key": k, "metricsIndex": i} for i, k in enumerate(keys)],
                "activityDetailMetrics": [{"metrics": s} for s in self.runs[run_id]["samples"]]}

    def get_activity_splits(self, run_id):
        return {"lapDTOs": self.runs[run_id]["laps"]}
