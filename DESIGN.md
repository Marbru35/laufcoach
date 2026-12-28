# Gestaltung

Glasflächen vor einer unscharfen Laufbahn: morgens bei Sonnenaufgang (hell), abends unter Flutlicht (dunkel). Das Farbschema folgt dem System.

- **Hintergrund:** `bg-day.webp` und `bg-night.webp`, selbst gerendert, liegen lokal. Feste Ebene über `body::before`.
- **Glas:** Klasse `.glass`, nur eine Ebene tief, nie Glas auf Glas. Ohne `backdrop-filter`, bei reduzierter Transparenz oder erhöhtem Kontrast werden die Flächen deckend.
- **Schrift:** Archivo (variabel, OFL). Wichtige Zahlen breiter geschnitten, Tabellen mit gleich breiten Ziffern.
- **Farben tragen Bedeutung:** Orange = hartes Training, Blau = lang und Erholung, Grün = locker und Körper. Status (gut, Warnung, schlecht) hat zusätzlich eine eigene Form. Text steht nie in Diagrammfarbe.
- **Übersicht:** oben nächstes Training und Tagesform, darunter ein Themenbereich zur Zeit (Laufen, Erholung, Körper) und die letzten Läufe. Begründungen erscheinen nur bei auffälligen Werten.
- **Handy:** Navigation unten, Tabellen werden zu Listen.

Alle Werte stehen als Variablen am Anfang von `laufcoach/static/style.css`.
