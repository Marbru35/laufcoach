# Gestaltung

Schwarz wie eine Laufbahn bei Nacht, Weiß wie ihre Linien. Immer dunkel, unabhängig vom System.

- **Motiv:** Eine beleuchtete Laufbahn liegt hinter der ganzen Seite und läuft in Kurven von Seite zu Seite (`track()` in `charts.js`). Bahn 1 trägt die Farbe der Trainingsart aus `data-kind` im ersten Bereich, ohne Training ist sie weiß. Text ohne Glas steht im Innenfeld, die Bahn quert erst darunter.
- **Glas:** Klasse `.glass`, dunkel getönt mit heller Kante von links oben. Es streut das Licht der Bahn dahinter, zwischen den Flächen bleibt sie scharf. Nie Glas auf Glas: Knöpfe und Felder darin sind nur heller getönt. Lange Listen und Tabellen haben keine Unschärfe, damit es am Handy flüssig bleibt. Nebentext hat auch an der hellsten Stelle mindestens 4,5:1 Kontrast. Bei reduzierter Transparenz oder erhöhtem Kontrast werden die Flächen deckend.
- **Erster Bereich:** das Wichtigste (`.bare`) direkt auf Schwarz, Messwerte daneben oder darunter auf Glas.
- **Falle:** Keine Deckkraft auf Elternteilen von `.glass`, sonst verliert es seinen Hintergrund.
- **Schrift:** Archivo (variabel, OFL). Wichtige Zahlen breiter geschnitten, Tabellen mit gleich breiten Ziffern.
- **Farben tragen Bedeutung:** Orange = hartes Training, Blau = lang und Erholung, Grün = locker und Körper. Status (gut, Warnung, schlecht) hat zusätzlich eine eigene Form. Text steht nie in Diagrammfarbe.
- **Kurz:** Zahlen und Formen vor Text. Hinweise höchstens ein kurzer Satz, Erklärungen nur in Details. Was ein Diagramm zeigt, steht nicht noch einmal als Satz daneben.
- **Übersicht:** nächstes Training mit den beiden folgenden, Tagesform, Schlaf und Schritte der letzten sieben Tage (`weekTile()`, Säule antippen wechselt den Tag), darunter ein Themenbereich zur Zeit (Laufen, Erholung, Körper) und die letzten Läufe.
- **Skalen (`gauge()`):** Ein Punkt auf einem Band, überall gleich: in der Tagesform ist das Band der Normalbereich, nach einem Lauf der Plan. Die Überschrift ist das Urteil („Puls zu hoch“), nicht der Name des Bereichs.
- **Läufe:** ein Monat als Kalender (`calendar()`), Punktfläche = Strecke, Farbe = Art, Ring = geplant. Darunter Bestzeiten wie auf einer Anzeigetafel, Schuhe, dann die Liste.
- **Ziel:** Abschnitte nach Dauer (`phases()`), der weiße Strich steht bei heute.
- **Coach:** zuerst die nächsten sieben Tage, am Handy nur die Läufe. Jeder geplante Lauf öffnet `#/plan/<Datum>`: Zielwerte, Ablauf als Säulen (Breite = Dauer, Höhe = Anstrengung), das Wetter zur üblichen Laufzeit mit passender Kleidung, worauf es ankommt, die letzten Läufe derselben Art. Das Wetter lädt für sich und hält die Seite nicht auf.
- **Handy:** Navigation unten, Tabellen werden zu Listen. In Home Assistant entfällt der eigene Name, weil er dort schon in der Kopfzeile steht. Hover nur mit Maus, dafür überall ein Zustand beim Drücken. Tippflächen mindestens 44px hoch (Umschalter 38px). Diagramme lassen sich antippen, der Wert bleibt stehen.

Alle Werte stehen als Variablen am Anfang von `laufcoach/static/style.css`.
