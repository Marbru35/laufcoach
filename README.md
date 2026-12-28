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

1. In Home Assistant die App **Samba share** installieren, Benutzername und Passwort festlegen, starten.
2. Am Rechner die Netzwerkfreigabe öffnen (Windows: `\\homeassistant.local`, macOS: im Finder `Cmd+K`,
   `smb://homeassistant.local`). Im Ordner `local_apps` (ältere Versionen: `addons`) einen Ordner
   `laufcoach` anlegen.
3. Diese vier Dinge aus dem Projektordner hineinkopieren: `laufcoach` (Ordner), `config.yaml`, `Dockerfile`,
   `requirements.txt`.
4. In Home Assistant den App-Store öffnen, oben rechts im Menü **Nach Updates suchen**. Unter
   **Lokale Apps** erscheint Laufcoach: installieren (dauert einige Minuten), starten und
   **In Seitenleiste anzeigen** einschalten.
5. Laufcoach öffnen und mit Garmin anmelden. Die Daten werden neu geladen.

Laufcoach hat keine eigene Anmeldung und nimmt deshalb nur Verbindungen von Home Assistant an. In der
Seitenleiste sehen es nur Administratoren. Datenbank und Garmin-Token sind Teil der
Home-Assistant-Sicherungen.

**Aktualisieren:** die vier Dinge erneut kopieren, dann im App-Store nach Updates suchen. Wurde die `version`
in `config.yaml` nicht erhöht, stattdessen auf der Seite von Laufcoach **Neu bauen** wählen.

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
