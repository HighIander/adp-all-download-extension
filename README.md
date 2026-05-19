# ADP alles herunterladen

Browser-Erweiterung für `https://adpworld.adp.com/`.

## Änderung in Version 1.3.0

Diese Version behebt den Fall, der in der Diagnose sichtbar war:

- Die Tabelle kann jetzt auch verarbeitet werden, wenn keine klassischen Tabellenzeilen erkannt werden, aber direkte `DocDownload`-Links im DOM stehen.
- Wenn keine Zeilen erkannt werden, nutzt die Erweiterung einen URL-only-Modus und lädt die gefundenen `DocDownload`-Links in visueller Reihenfolge.
- Die Seitennavigation wurde robuster gemacht: Der Bereich `1 - 50 von ...` wird gezielt gesucht, damit nicht versehentlich der gesamte Seitencontainer als Paginator verwendet wird.
- Das Protokoll zeigt jetzt pro Seite getrennt an: erkannte Tabellenzeilen, gefundene `DocDownload`-Links und tatsächlich verarbeitete Download-Einträge.
- Die Diagnose listet bei URL-only-Modus die ersten gefundenen Links mit Kontext auf.

Hinweis zum Datumsfilter: Wenn ADP die Zeilenstruktur nicht im DOM ablegt und einem Link deshalb kein Datum zugeordnet werden kann, wird der Link im URL-only-Modus trotz Datumsfilter übernommen. Das ist absichtlich konservativ, damit keine Dokumente unbemerkt fehlen. Der Report weist solche Fälle aus.

## Installation in Chrome oder Edge

1. ZIP entpacken.
2. `chrome://extensions/` oder `edge://extensions/` öffnen.
3. Entwicklermodus aktivieren.
4. Die alte Version entfernen oder deaktivieren.
5. **Entpackte Erweiterung laden** wählen.
6. Den Ordner `adp-all-download-extension-v4` auswählen.
7. ADP neu laden.

## Nutzung

- Auf der ADP-Dokumentseite erscheint oben links, 250 px vom linken Rand, der Button **alles herunterladen**.
- Daneben kann ein Startdatum gewählt werden.
- **Details** zeigt das Live-Protokoll.
- **Diagnose speichern** erscheint, sobald ein Diagnosebericht vorliegt.

## Technischer Ansatz

Die Erweiterung injiziert keinen Code in die ADP-Seite selbst. Sie sucht nach direkten Links wie

`/AdpwAdpaWeb/DocDownload?Token=...&docid=...`

und lädt diese per `fetch(..., credentials: "include")`. Die ZIP wird lokal im Browser erzeugt.
