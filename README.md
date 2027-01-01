# Laufcoach

Lokale App, die deine Daten aus Garmin Connect abruft, als Dashboard zeigt und daraus Trainings
vorschlägt, zum Beispiel das Tempo für deine nächsten 4x4-Intervalle.

## Starten

Voraussetzung: [Python 3.12 oder neuer](https://www.python.org/downloads/).

- **Windows:** Doppelklick auf `start.bat`
- **macOS:** Doppelklick auf `start.command`. Blockt macOS das, im Terminal `sh start.sh` ausführen.
- **Linux:** `./start.sh`

Der Browser öffnet `http://localhost:8765`. Dort mit dem Garmin-Konto anmelden oder erst die
Beispieldaten ansehen. Der erste Abruf dauert einige Minuten.

Solange das Programm läuft, holt es alle 2 Stunden neue Daten, außerdem bei jedem Start. Damit es immer
läuft, trage die Startdatei im Autostart ein (Windows: `Win+R`, `shell:startup`, Verknüpfung ablegen;
macOS: Systemeinstellungen, Anmeldeobjekte).

## Mit Home Assistant (Raspberry Pi, auch am iPhone)

Als App (früher „Add-on“) läuft Laufcoach dauerhaft neben Home Assistant und erscheint dort in der
Seitenleiste, auch in der Home-Assistant-App am Handy und unterwegs. Voraussetzung ist Home Assistant OS
auf einem 64-Bit-System, zum Beispiel einem Raspberry Pi 4.

1. In Home Assistant den App-Store öffnen, oben rechts im Menü **Repositorys** wählen und
   `https://github.com/Marbru35/laufcoach` hinzufügen.
2. Laufcoach erscheint im App-Store: installieren (dauert einige Minuten), starten und
   **In Seitenleiste anzeigen** einschalten.
3. Laufcoach öffnen und mit Garmin anmelden. Die Daten werden neu geladen.

Laufcoach hat keine eigene Anmeldung und nimmt deshalb nur Verbindungen von Home Assistant an. In der
Seitenleiste sehen es nur Administratoren. Datenbank und Garmin-Token sind Teil der
Home-Assistant-Sicherungen.

**Aktualisieren:** Home Assistant sucht regelmäßig nach neuen Versionen und zeigt sie als Update an. Sofort
geht es im App-Store über **Nach Updates suchen**. Ein Update erscheint nur, wenn die `version` in
`config.yaml` erhöht wurde.

## So entsteht das 4x4-Tempo

Bis zu vier Quellen werden gewichtet gemittelt:

| Quelle | Gewicht | Prinzip |
| --- | --- | --- |
| Letzte 4x4-Einheiten (8 Wochen) | bis 4, je neuer desto mehr | Gelaufenes Tempo, korrigiert nach Puls am Ende der Wiederholungen (Ziel 90–95 % HFmax) und Tempoverlust |
| Puls-Tempo-Verhältnis (10 Wochen) | 1,5 | Gerade durch gleichmäßige Abschnitte, verlängert bis HFmax |
| VO2max der Uhr | 1 | Umrechnung nach Daniels, davon 95 % |
| Bestleistung (90 Tage) | 1, sonst nur Untergrenze | VDOT des besten Abschnitts, zählt voll nur bei hohem Puls |

Die letzte 4x4-Einheit begrenzt, wie weit sich das Tempo auf einmal ändert. War der Puls schon am
oberen Rand, wird es nicht schneller.

Tagesform und Wochenplan nutzen Ruhepuls, HRV, Schlaf, Trainingsbereitschaft, Belastung der letzten
7 gegen 28 Tage und den Abstand zur letzten harten Einheit. Die Regeln stehen in `laufcoach/coach.py`.

## So entsteht die Woche

Standard sind drei Läufe mit mindestens einem Ruhetag dazwischen, die Anzahl lässt sich einstellen:

| Lauf | Wozu | Regel |
| --- | --- | --- |
| 4x4 | VO2max | Mindestens 2 Tage Abstand zur letzten harten Einheit |
| Langer Lauf | Ausdauerbasis | Über 10 km und mindestens 1 Stunde, sonst höchstens 10 % weiter als der längste Lauf der letzten 30 Tage |
| Lockerer Lauf | Umfang ohne Ermüdung | Füllt den restlichen Umfang |

Grundlagen: [Helgerud u. a. 2007](https://pubmed.ncbi.nlm.nih.gov/17414804/) (4x4 steigert die VO2max stärker als
ruhiges Laufen), [Muñoz u. a. 2014](https://pubmed.ncbi.nlm.nih.gov/23752040/) (überwiegend locker, wenig hart) und
[Frandsen u. a. 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC12421110) (mehr Verletzungen, wenn ein Lauf den längsten
der letzten 30 Tage um über 10 % übertrifft).

## Ziel, Verschieben, Rückblick

- **Ziel:** Strecke, Datum und auf Wunsch eine Zeit unter Coach eintragen. Der lange Lauf wächst dann bis zur Länge, die das
  Ziel braucht (höchstens 8 % über dem längsten der letzten 30 Tage). Ab acht Wochen vorher wechselt 4x4 mit Training im
  Zieltempo, höchstens 3 % schneller als heute möglich. In den letzten zwei Wochen sinkt der Umfang um gut 40 % bei gleichem
  Tempo ([Bosquet u. a. 2007](https://pubmed.ncbi.nlm.nih.gov/17762369/)).
- **Verschieben:** Im geplanten Lauf einen anderen Tag antippen oder den Tag freihalten. Die übrige Woche ordnet sich neu.
- **Geplant und gelaufen:** Verglichen wird mit dem Plan, den Laufcoach zuletzt vor dem Lauf gezeigt hat.
- **Gefühl:** Fühlt sich ein lockerer Lauf hart an oder warst du am Limit, plant der Coach mehr Erholung.
- **Bestzeiten:** der schnellste Abschnitt irgendwo in einem Lauf, ohne Laufband, aus den letzten zwölf Monaten.
- **Schuhe:** Ein Lauf zählt zum neuesten Paar in Benutzung, im Lauf lässt sich ein anderes wählen.

## Wetter

Beim geplanten Lauf stehen Temperatur, Regen und Wind für morgens, mittags und abends, dazu passende Kleidung.
Vorausgewählt ist die Tageszeit, zu der du sonst läufst. Die Vorhersage kommt von [Open-Meteo](https://open-meteo.com/)
(CC BY 4.0, kostenlos für private Nutzung) und reicht acht Tage. Verschickt wird nur der Ort, und erst, nachdem du ihn
bestätigt oder in den Einstellungen eingetragen hast.

## Gut zu wissen

- Garmin hat für Privatpersonen keine offizielle Schnittstelle. Laufcoach nutzt die Bibliothek
  [garminconnect](https://github.com/cyberjunky/python-garminconnect). Ändert Garmin etwas, kann der Abruf
  ausfallen; dann in `requirements.txt` eine neuere Version eintragen und neu starten.
- Meldet Garmin zu viele Anfragen, pausiert Laufcoach 6 Stunden. Nicht mehrfach hintereinander anmelden.
- Alles liegt im Ordner `data`: Datenbank und Anmelde-Token, kein Passwort. Den Ordner nicht weitergeben.
- Die Vorschläge sind Trainingshilfen, keine medizinische Beratung.

## Tests

```bash
.venv/bin/python -m pip install pytest pytest-xdist httpx
```

```bash
.venv/bin/python -m pytest -n 4
```
