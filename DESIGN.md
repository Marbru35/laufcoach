# Gestaltung

Schwarz wie eine Laufbahn bei Nacht, Weiß wie ihre Linien. Immer dunkel, unabhängig vom System.

- **Motiv:** Eine beleuchtete Laufbahn liegt hinter der ganzen Seite und läuft in Kurven von Seite zu Seite (`track()` in `charts.js`). Bahn 1 trägt die Farbe der Trainingsart aus `data-kind` im ersten Bereich, ohne Training ist sie weiß. Text ohne Glas steht im Innenfeld, die Bahn quert erst darunter.
- **Glas:** Klasse `.glass`, dunkel getönt mit heller Kante von links oben. Es streut das Licht der Bahn dahinter, zwischen den Flächen bleibt sie scharf. Nie Glas auf Glas: Knöpfe und Felder darin sind nur heller getönt. Lange Listen und Tabellen haben keine Unschärfe, damit es am Handy flüssig bleibt. Nebentext hat auch an der hellsten Stelle mindestens 4,5:1 Kontrast. Bei reduzierter Transparenz oder erhöhtem Kontrast werden die Flächen deckend.
- **Erster Bereich:** das Wichtigste (`.bare`) direkt auf Schwarz, Messwerte daneben oder darunter auf Glas.
- **Falle:** Keine Deckkraft auf Elternteilen von `.glass`, sonst verliert es seinen Hintergrund.
- **Schrift:** Archivo (variabel, OFL). Wichtige Zahlen breiter geschnitten, Tabellen mit gleich breiten Ziffern.
- **Farben tragen Bedeutung:** Orange = hartes Training, Blau = lang und Erholung, Grün = locker und Körper. Status (gut, Warnung, schlecht) hat zusätzlich eine eigene Form. Text steht nie in Diagrammfarbe.
- **Übersicht:** oben nächstes Training und Tagesform, darunter ein Themenbereich zur Zeit (Laufen, Erholung, Körper) und die letzten Läufe. Begründungen erscheinen nur bei auffälligen Werten.
- **Handy:** Navigation unten, Tabellen werden zu Listen. In Home Assistant entfällt der eigene Name, weil er dort schon in der Kopfzeile steht. Hover nur mit Maus, dafür überall ein Zustand beim Drücken. Tippflächen mindestens 44px hoch (Umschalter 38px). Diagramme lassen sich antippen, der Wert bleibt stehen.

Alle Werte stehen als Variablen am Anfang von `laufcoach/static/style.css`.
