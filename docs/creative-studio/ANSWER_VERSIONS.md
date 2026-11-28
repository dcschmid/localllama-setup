# Antwort erneut generieren und Antwortversionen

Unter jeder Studio-Antwort steht ein Refresh-Symbol („Antwort erneut generieren“). Es sendet den **gespeicherten Prompt** derselben Antwort noch einmal und speichert das Ergebnis als **neue Version** dieser Antwort. Nichts wird überschrieben oder gelöscht: frühere Versionen behalten ihren Text, ihre Aufträge, Bilder und Dateien und sind über „Version 2 von 3“ jederzeit zu öffnen. Die Funktion baut auf den Nachrichtenversionen auf ([Nachrichten bearbeiten und kopieren](MESSAGE_ACTIONS.md)).

## Bedienung

- **Einfache Antwort** (Chat, Schreibantwort): Ein Klick startet sofort. Die bisherige Antwort bleibt sichtbar. Darunter steht der echte Zustand der Anfrage: „Neue Antwort wird erstellt.“, was das Modell gerade tut (Anfrage wird verarbeitet, das Modell verarbeitet die Anfrage, Antwort wird geschrieben mit Wortzahl), die vergangene Zeit und **Stopp**. Es gibt keine Prozentzahlen und keine Zeitprognosen. Ist die Antwort fertig, ersetzt sie die alte in der Ansicht, ein Screenreader hört „Neue Antwort ist fertig. Version 2 von 2.“, und der Fokus bleibt am Button.
- **Antwort eines Auftrags** (Inhaltsauftrag, Bild, Recherche, Story-Planung): Der Button fragt den Server, was sich sicher neu erstellen lässt. Betrifft ein neuer Auftrag nur einen Text oder ein Bild, startet er sofort. Der neue Auftrag läuft, während die **bisherige Version offen bleibt**. Darunter zeigt der gemeinsame Task-Status (Schritt, Laufzeit, Aktivität, Fehler) den neuen Auftrag. Ist er fertig, wechselt die Ansicht zur neuen Version. „Neue Version anzeigen“ wechselt früher.
- **Auswahl vor dem Start**, wenn ein Auftrag mehr als Text erzeugt hat (Bild, Markdown-Datei) oder lange läuft (Recherche): direkt in der Nachricht, ohne Dialog.
  - „Nur den Text neu erstellen“ (das Bild und die Datei bleiben unverändert und werden nicht wiederholt),
  - „Text, Bild und Datei neu erstellen“ (ein neues Bild und eine neue Datei, die ersten bleiben),
  - „Die Recherche neu starten?“ als Bestätigung.
  
  Der Server verlangt diese Auswahl. Eine Anfrage ohne sie wird mit 409 abgelehnt.
- **Wenn es nicht geht**, bleibt der Button sichtbar (`aria-disabled`, mit Tooltip) und ein Klick sagt den Grund neben den Aktionen und im Screenreader: „Der Auftrag läuft noch (…). Er wird nicht abgebrochen; warte, bis er fertig ist.“ oder „Eine Story-Produktion startest du nicht von einer Nachricht aus neu. In ihrer Karte kannst du einzelne Schritte wiederholen; alle Kapitel und Bilder bleiben erhalten.“
- **Fehler:** Die bisherige Antwort bleibt. Unter ihr steht „Die neue Antwort konnte nicht erstellt werden. Deine bisherige Antwort bleibt erhalten.“ mit dem Grund, **Erneut versuchen** und **Schließen**. Eine leere Antwort ist keine Version. **Stopp** bricht ab; eine halbe Antwort wird nicht gespeichert.
- Das Eingabefeld unten wird nicht angerührt: sein Text und sein Fokus bleiben, es zeigt nur den Stopp-Knopf, solange etwas läuft.

## Datenmodell

Kein neues Nachrichtenformat. Eine neu generierte Antwort ist eine **neue Assistentennachricht** mit

```json
{"revision": {"group": "<Id der ersten Antwort>", "n": 2, "replaces": "<Id der Antwort, die neu erstellt wurde>"}}
```

in `meta`. Der Prompt bleibt die eine Nutzernachricht. Die Regel, welche Nachrichten die aktuelle Version bilden, ist dieselbe wie bei bearbeiteten Nachrichten (`libexec/creative_studio_revisions.py`, `web/src/lib/revisions.ts`): Eine Revision ersetzt das sichtbare Mitglied ihrer Gruppe **und alles, was danach kam**. Das Ersetzte ist die frühere Version.

Der Browser sendet `X-Studio-Regenerates: <Antwort-Id>` mit allen Anfragen einer Neuerstellung. Der Server

- speichert den Prompt dann **nicht** noch einmal (`store_message` überspringt die Nutzernachricht),
- versieht die **erste** dabei gespeicherte Antwort (Chat-Stream, Schreibantwort oder Auftragsmarker) mit `revision`,
- prüft vorab (`_regeneration_gate`): Die Antwort gehört zum Chat, ist die aktuelle Version, hat einen Prompt, es läuft für den Antwortplatz weder ein Auftrag noch eine zweite Neuerstellung, und die Auswahl liegt vor. Sonst 404 (`regeneration_invalid`) oder 409 (`regeneration_blocked` mit Grund und Satz, `regeneration_scope_required`).
- schreibt einen Versuch ohne neue Version in die Tabelle `regeneration_log` (`failed` mit Fehlercode, `cancelled`). `GET /api/sessions/<id>/messages/<id>/regeneration` nennt zusätzlich `last_failure`.

Die ausgewählte Version pro Chat steht im Browser (`localStorage`, `studio.versions.<Chat>`) und kehrt nach einem Neustart zurück. Eine ungültige Auswahl wird verworfen.

`GET /api/sessions/<id>/messages/<id>/regeneration` liefert die Einschätzung aus `libexec/creative_studio_regenerate.py`, gelesen aus den gespeicherten Nachrichten und Aufträgen (nie aus dem sichtbaren Text): `allowed`, `reason` und `message`, `kind` (`answer`, `task`, `image`, `research`, `planning`), `mode` (`stream`, `job`), `scopes`, `needs_choice`, `artifacts` und die Id der Prompt-Nachricht.

## Gesprächszweige

Wird eine Antwort neu erstellt, auf die schon weitere Nachrichten folgen, wandern **diese Folgenachrichten mit der alten Version in ihren Zweig**. Die Ansicht zeigt Prompt und neue Antwort. Wer zur früheren Version wechselt, sieht die alte Antwort **mit** ihren Folgenachrichten und Aufträgen, markiert als „Studio · frühere Version“ mit dem Hinweis, dass die Nachrichten darunter zu dieser Version gehören. Neue Nachrichten gehören immer zur aktuellen Version. Nichts vermischt sich: Das Modell sieht für die neue Antwort nur, was vor ihrem Prompt stand, nie die ersetzte Antwort oder ihre Folgen. Planung und Briefings (`planning_source`, Gliederungsbrief) ignorieren frühere Versionen.

Bearbeitete Prompts und neu erstellte Antworten arbeiten zusammen: Der Prompt hat „Fassung“, die Antwort hat „Version“. Wer einen Prompt bearbeitet, startet eine neue Antwort in der neuen Fassung, die wieder Versionen bekommen kann.

## Human Writing und Qualitätssicherung

Die Neuerstellung nutzt **denselben Weg wie die ursprüngliche Antwort**, deshalb gilt dieselbe Pipeline, nicht eine schwächere:

- **Inhaltsauftrag** (Steckbrief, Beschreibung, Mail, …): Der Prompt läuft erneut durch den Intent-Entwurf, Ordnerwissen, Schreibskill und die zentrale Pipeline `Generate → Audit → Auto-Fix → Recheck → Save` (`creative_studio_quality.py`, de und en). Korrekturen werden als Version des neuen Dokuments gespeichert, der Nachweis liegt am neuen Auftrag.
- **Schreibantwort im Chat** (Geschichte, Artikel): wieder `/api/write` mit dem Alias `creative-writing`, der das Human-Writing-Template trägt, mit Ordnerwissen und Projektkontext.
- **Chat-Antwort:** wieder `/api/chat` mit Ordnerwissen.

Eine neue Schreibantwort legt kein weiteres Dokument an (der Entwurf der ersten Version bleibt), „Als Dokument speichern“ steht an jeder Version.

## Aufträge und Artefakte

| Antwort | Verhalten |
| --- | --- |
| Chat-Antwort, Schreibantwort | neue Version per Stream, der Prompt wird nicht noch einmal gespeichert |
| Inhaltsauftrag nur mit Text | neuer Auftrag, neues Dokument mit Prüfung; das erste Dokument bleibt |
| Inhaltsauftrag mit Bild oder Datei | Auswahl: nur Text (`regenerate_scope=text`: Bild- und Export-Schritt entfallen) oder alles |
| Bildauftrag | neues Bild als neue Version; die erste Bilddatei bleibt |
| Recherche | nur nach Bestätigung, neues Dossier |
| Story-Planung (abgeschlossen) | neuer Planungsauftrag; die erste Planung bleibt |
| Story-Produktion, Artikelproduktion mit Recherche | **nie** von einer Nachricht aus; Grund sichtbar, die Karte bietet einzelne Schritte |
| Auftrag läuft, pausiert oder wartet | blockiert, ohne den Auftrag anzufassen; das gilt auch für einen noch laufenden Auftrag einer früheren Version desselben Platzes |

Jede Version ist eine eigene Nachricht mit eigener Auftrags-Id. Artefakte (Dokumente, Bilder, Dateien) gehören so eindeutig zur Version, die sie erzeugt hat. Kein Pfad löscht oder überschreibt eine Datei.

## Tests

- `tests/creative-studio-regenerate.py` (35): Versionsregel für Antworten, Klassifikation (`describe`) für alle Auftragsarten und Zustände, der echte Server (eine Version, Prompt nur einmal, Zweige, Ablehnungen, Fehlversuch mit Protokoll, zwei Anfragen für einen Platz, Abbruch, laufender Auftrag) und Inhaltsaufträge mit dem Prüfpfad auf Deutsch und Englisch (Text neu, Bild und Datei bleiben, Auswahl „alles“, Korrekturen gespeichert, erste Artefakte unverändert).
- `tests/creative-studio-regenerate.mjs` (14, Firefox): alle Abläufe gegen den echten Server mit einem Modell- und Bilddienst-Ersatz, inklusive axe (Hell und Dunkel, Desktop und Telefon), Tastatur, Touch ohne Hover, Neustart des Browsers, langer Chat.
- `tests/creative-studio-production.py --serve-fixture` hat dafür einen Modell-Ersatz (`{{fail:2}}`, `{{slow:2}}`, `{{empty:2}}` steuern die zweite Anfrage eines Prompts) und einen Bilddienst, der auch ohne Idempotenz-Schlüssel antwortet.
- Aufruf: `python3 tests/creative-studio-production.py --serve-fixture 18713`, dann `NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18713 node tests/creative-studio-regenerate.mjs`.

## Bekannte Einschränkungen

- Neu erstellt wird nur die **aktuelle** Version einer Antwort. Von einer früheren Version aus gibt es den Button nicht; die aktuelle ist ein Klick entfernt.
- Eine Neuerstellung einer Schreibantwort speichert keinen weiteren Entwurf und keine Entwurfsübernahme. Der erste Entwurf bleibt in der Bibliothek.
- Zwischen zwei Browser-Profilen wird die gewählte Version nicht geteilt (sie liegt im Browser). Ein anderes Profil sieht die aktuelle Version.
- Läuft ein Auftrag einer neuen Version, während der Browser geschlossen ist, bleibt nach dem Öffnen die zuletzt gewählte (frühere) Version offen. Der Hinweis „Neue Version anzeigen“ erscheint, solange der Auftrag läuft; ist er schon fertig, öffnet der Versionsschalter die neue Version.
- Eine Story-Produktion und eine Artikelproduktion mit Recherche werden bewusst nicht von einer Nachricht aus neu gestartet.
- Die Pipeline Generate → Audit → Auto-Fix gibt es für Inhaltsaufträge. Chat- und Schreibantworten im Chat laufen auch beim ersten Mal ohne Audit-Pipeline; die Neuerstellung ist dort gleichwertig, nicht strenger.
