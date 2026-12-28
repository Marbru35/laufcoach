"""Leistungsformeln. Geschwindigkeiten in m/s, Zeiten in Sekunden.

VO2 <-> Tempo und die Dauerleistungskurve: Daniels & Gilbert (1979), Basis der VDOT-Tabellen.
"""

from math import exp, sqrt

# 4x4 min: ~95 % der Geschwindigkeit bei VO2max (vVO2max); der Puls erreicht dabei
# 90-95 % HFmax (Helgerud et al. 2007 und Folgestudien).
SHARE_4X4 = 0.95
HR_4X4 = (0.90, 0.95)


def vo2_at(speed: float) -> float:
    v = speed * 60
    return -4.60 + 0.182258 * v + 0.000104 * v * v


def speed_at_vo2(vo2: float) -> float:
    a, b, c = 0.000104, 0.182258, -4.60 - vo2
    return (-b + sqrt(b * b - 4 * a * c)) / (2 * a) / 60


def sustainable_share(seconds: float) -> float:
    """Anteil der VO2max, der über eine Renndauer gehalten werden kann."""
    t = seconds / 60
    return 0.8 + 0.1894393 * exp(-0.012778 * t) + 0.2989558 * exp(-0.1932605 * t)


def vdot(distance: float, seconds: float) -> float:
    return vo2_at(distance / seconds) / sustainable_share(seconds)


def race_time(vdot_value: float, distance: float) -> float:
    lo, hi = distance / 8.0, distance / 1.0
    for _ in range(60):
        mid = (lo + hi) / 2
        if vdot(distance, mid) > vdot_value:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def pace(speed: float) -> float:
    """Sekunden pro Kilometer."""
    return 1000 / speed


def fmt_pace(speed: float) -> str:
    s = round(pace(speed))
    return f"{s // 60}:{s % 60:02d}"
