# Gestaltung

Schwarz wie eine Laufbahn bei Nacht, Weiß wie ihre Linien. Immer dunkel, unabhängig vom System.

- **Motiv:** Um den ersten Bereich von Übersicht, Coach, einzelnem Lauf und Anmeldung zieht sich die Kurve einer Laufbahn (`lanes()` in `charts.js`). Bahn 1 trägt die Farbe der Trainingsart. Das Motiv kommt nur dort vor, sonst bleibt alles ruhig.
- **Flächen:** Grund ist echtes Schwarz. Der erste Bereich steht ohne Fläche darauf, alle anderen auf `--surface`. Unschärfe nur bei der Navigation, unter der Inhalt durchläuft.
- **Schrift:** Archivo (variabel, OFL). Wichtige Zahlen breiter geschnitten, Tabellen mit gleich breiten Ziffern.
- **Farben tragen Bedeutung:** Orange = hartes Training, Blau = lang und Erholung, Grün = locker und Körper. Status (gut, Warnung, schlecht) hat zusätzlich eine eigene Form. Text steht nie in Diagrammfarbe.
- **Übersicht:** oben nächstes Training und Tagesform, darunter ein Themenbereich zur Zeit (Laufen, Erholung, Körper) und die letzten Läufe. Begründungen erscheinen nur bei auffälligen Werten.
- **Handy:** Navigation unten, Tabellen werden zu Listen. In Home Assistant entfällt der eigene Name, weil er dort schon in der Kopfzeile steht. Hover nur mit Maus, dafür überall ein Zustand beim Drücken. Tippflächen mindestens 44px hoch (Umschalter 38px). Diagramme lassen sich antippen, der Wert bleibt stehen.

Alle Werte stehen als Variablen am Anfang von `laufcoach/static/style.css`.
