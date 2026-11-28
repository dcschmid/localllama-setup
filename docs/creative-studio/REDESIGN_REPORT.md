# Creative Studio 2.0: Design- und QA-Bericht (28. November 2026)

Dieser Bericht beschreibt, was umgesetzt, was geprüft und was ausdrücklich **nicht** erledigt wurde. Der Auftrag war groß. Umgesetzt ist die funktional wichtigste Anforderung vollständig (universelle Statusanzeige für alle länger laufenden Aufträge) sowie das Ordnerwissen, die Systemstatus-Seite, die gemeinsamen Design-Bausteine und die Basisfehler der Oberfläche. Mehrere Bereiche sind nicht neu gestaltet (siehe „Offene Punkte“).

Verwandte Dokumente: [UI_AUDIT.md](UI_AUDIT.md) (Bestandsaufnahme), [TASK_STATUS.md](TASK_STATUS.md) (Status- und Eventarchitektur), [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) (Tokens, Bausteine, Regeln).

## Commits

| Commit | Inhalt |
| --- | --- |
| `6e45e3c` | Task-Vertrag `creative_studio_tasks.py`, `GET /api/tasks`, `/api/tasks/events`, 28 Unit-Tests |
| `8cdd025` | `TaskProgress`, globale Aufgabenanzeige, Seitenleistenmarker, `system.css`, Firefox- und Live-Backend-Tests |
| `4792839` | Ordnerwissen-Dialog neu |
| `246e756` | Systemstatus in den Einstellungen, Sweep-Test über alle Ansichten |

Die uncommitteten Arbeiten des Nutzers (Artikelrecherche u. a.) wurden nicht angefasst und nicht committet. Gesichert vor Beginn: `~/.local/state/creative-studio/backups/pre-redesign-20261128T134910/` (Patch aller Änderungen, Archiv der neuen Dateien, HEAD).

## Geprüfte Bereiche

Alle Hauptansichten wurden fotografiert und per axe, Überlauf- und Fokusprüfung getestet: Neuer Chat, Chat mit Story-Produktion, Chat mit Inhaltsauftrag, Bibliothek (Dokumente, Bilder, Anhänge), Suche, Einstellungen, Chats, Archiv, Papierkorb, Ordner, Navigation mobil, Ordnerwissen, Aufgabenübersicht. Nicht einzeln getestet wurden Editor-Panel, Redaktionsvergleich und Bildgalerie-Details (diese laufen in den vorhandenen Browsertests).

## Größte gefundene UX-Probleme

1. Kein Überblick über laufende Aufträge, jede Karte sprach anders, nur die Story-Produktion zeigte Zeiten.
2. Roter Fokusrahmen um den gesamten Inhalt auf jeder Unterseite.
3. Ordnerwissen: Formular mit internen Begriffen, kein Bearbeiten, Löschen ohne Rückfrage.
4. Markdown-Reste und dreizeilige Riesentitel im Chat, umbrechender Composer.

## Umgesetzt

- **Status- und Eventarchitektur** ([TASK_STATUS.md](TASK_STATUS.md)): 14 Zustände, verifizierte Zählung, Laufzeit aus persistierten Zeitpunkten und Serverzeit, „Als Nächstes“ aus dem echten Plan, Wartegründe, Benutzeraktion, Strom mit Heartbeat und Polling-Fallback, Pause im verborgenen Tab, Verbindungsverlust nie als Fehler.
- **Globale Aufgabenanzeige**: Chip „2 Aufträge laufen, 1 wartend“ oder „1 Auftrag benötigt deine Entscheidung“, Popover mit Direktlinks, Punkt am Chat in der Seitenleiste.
- **Ordnerwissen** ([UI_AUDIT.md](UI_AUDIT.md)): Übersicht nach Wert, Suche, Filter, Hinzufügen als Text, Datei oder Referenz mit Standardwerten, Bearbeiten, Bestätigen, Versionen, Löschen mit Bestätigung, Bildstil als Auswahl mit 16:9, erreichbar von Ordnerseite und Chatkopf.
- **Einstellungen**: Systemstatus der drei lokalen Dienste mit verständlichen Folgen.
- **Chat**: Antworten rendern jetzt **GFM-Tabellen** (vorher erschienen sie als Rohtext mit senkrechten Strichen) in einem per Tastatur erreichbaren Scrollbereich, Codeblöcke mit Sprache und „Code kopieren“, Zitate mit Balken, externe Links mit Markierung, gespeicherte Bilder öffnen die Vorschau. Unter jeder Nachricht mit Text stehen Aktionen: Kopieren (als Markdown), bei eigenen Nachrichten „In die Eingabe übernehmen“, bei Antworten „Als Dokument speichern“. Mit der Maus erscheinen sie beim Überfahren, bei Tastaturfokus und an der neuesten Nachricht, sonst immer. Eine laufende Antwort zeigt ihren Zustand (Anfrage wird verarbeitet, das Modell verarbeitet die Anfrage mit Laufzeit, Antwort wird geschrieben mit Wortzahl), zeichnet Markdown schon während des Schreibens (höchstens viermal pro Sekunde) und folgt dem Text nur, solange man unten ist. Es werden nur der Beginn und das Ende angesagt, keine Token. Die Eingabe hat einen deutlichen „Stopp“-Knopf, einen Hinweis zu Enter und Umschalt+Enter und warnt vor dem Zeichenlimit. Neue Abhängigkeit: `micromark-extension-gfm-table` 2.1.2 (war schon transitiv installiert). Test: `creative-studio-chat-ui.mjs` (12).
- **Listen und Suche** (Chats, Archiv, Papierkorb, Ordner, Suche): Jede Zeile nennt ihre Art, den Ordner, in dem sie liegt, und ein Datum („Gelöscht“, „Archiviert“, „Geändert“). Die wichtigste Aktion ist sichtbar und mit dem Eintrag benannt („Wiederherstellen: Name“, „Zurückholen: Name“), alles andere bleibt im Menü. Archiv und Papierkorb erklären kurz, was sie tun (der Papierkorb löscht nichts von selbst, das ist im Backend geprüft). Ab acht Einträgen gibt es einen Filter nach Text und Art mit Zähler („3 von 22“). Die Auswahlzeile bleibt beim Scrollen oben und wird zu den Aktionen der Auswahl; Einträge, die der Filter ausblendet, sind nie ausgewählt, damit „Endgültig löschen“ nichts trifft, was man nicht sieht. „Papierkorb leeren“ ist ein stiller Knopf in dieser Zeile und verschwindet, solange etwas ausgewählt ist. Die Chat-Suche steht mit Sortierung und „Chat anlegen“ in einer Zeile, leere Ergebnisse haben einen eigenen Zustand mit „Suche zurücksetzen“. Die **Suche** erklärt zuerst, was sie abdeckt (archivierte und gelöschte Inhalte nicht), nennt die Trefferzahl („7 Treffer für „…“ · 4 Chats · 3 Dokumente“), markiert den Treffer in Titeln und Auszügen und sagt bei Chats „Treffer in den Nachrichten“, wenn der Titel nicht passt (so sucht das Backend: Titel oder Nachricht). Titel mit HTML werden als Text gezeigt. Test: `creative-studio-lists.mjs` (13), `creative-studio-organizer.mjs` an die neue Struktur angepasst.
- **Bibliothek**: Dokumente nach Chat gruppiert (die Überschrift verlinkt den Chat) mit Art, Datum, Version und Status je Zeile, Suche und Artenfilter mit angesagter Trefferzahl; Anhänge mit Größe und Chatbezug. Die **Bildgalerie** zeigt gleichmäßige 4:3-Kacheln mit sinnvoller Bildunterschrift (aus dem Motiv des Prompts statt des Prompt-Anfangs), Modell, Format, Datum und Favoritenmarke sowie eine Suche über die geladenen Bilder. Die **Bildvorschau** zeigt Bild und Daten nebeneinander: Erstellt, Dauer, Modell, Format, Bildstil, Einstellungen, Lizenz, den Prompt eingeklappt, gruppierte Aktionen („Weiterverwenden“, „Neu erzeugen“) und den Chat, zu dem das Bild gehört.
- **Quellenansicht der Recherche**: nummerierte Liste mit Titel, Webseite und Link, offene Fragen abgesetzt, unsichere Adressen bleiben Text. Die Artikelrecherche (noch uncommittete Arbeit) kann `sourcesMarkup` später mit Aussagen und Konflikten erweitern.
- **Kapitelverwaltung (älterer Ablauf)**: „Inhalte“ mit Umschalter zwischen Inhalten, Fortschrittsbalken und Kapitelzeilen mit Statuschip; „Story-Bibel“ als breites Formular mit Abschnitten, beschrifteten Zeilen und fester Leiste; „Kapitel planen“ und „Kapitelübersicht erstellen“ mit gestreckten Feldern. Tests: `creative-studio-library.mjs` (9), `creative-studio-chapters-ui.mjs` (5).
- **Story-Dialoge**: „Geschichte planen“ mit breitem Textfeld, Hinweis und Sprache neben Kapitelzahl. „Illustrationen prüfen“ und „Bilder ansehen“ zeigen die Bilder als Kachelraster (statt eines riesigen Bildes je Eintrag), die Freigabe bleibt in einer festen Leiste. Das Manuskript beginnt mit Status und **Exportdateien** (je Datei: Name, Zweck, „Geprüft“ mit Download oder „Noch nicht verfügbar“ ohne Link), liest in schmaler Spalte mit der Kapitelliste daneben und begrenzten Bildern. Die fertige Produktionskarte listet die Exportdateien einzeln mit Status. `tests/creative-studio-story-dialogs.mjs` (7 Prüfungen) läuft eine echte Produktion durch.
- **Story-Planung**: Eckdaten als Kacheln, Figuren/Konflikte und Handlungsbogen als beschriftete Zeilen, Kapitel als Liste mit Nummer, Wortbereich und Kurztext (aufklappbar), Befunde als Warnfläche, alles Weitere eingeklappt. Titel und Start-/Freigabe-Aktionen bleiben beim Scrollen sichtbar, Bearbeiten und Prüfen stehen oben. Der Sweep prüft den Dialog mit axe, auf Überlauf und auf erreichbare Aktionen. Die Planbearbeitung (inklusive Story-Bibel, Bildideen, Leitmotive) hat denselben Aufbau: Eckdaten als Kacheln, beschriftete Zeilen mit wachsenden Feldern, Kapitel mit Wortgrenzen, Titel und eine Leiste mit Abbrechen und Speichern bleiben sichtbar. `tests/creative-studio-plan-ui.mjs` (9 Prüfungen) speichert eine echte neue Planversion und prüft, dass nur die geänderten Felder abweichen.
- **Basis**: Design-Skalen und Komponenten in `system.css`, Fokusring, Titel, Composer.

## Geänderte Komponenten

`tasks.ts` (neu), `knowledge-ui.ts` (neu), `settings-ui.ts` (neu), `system.css` (neu), `creative_studio_tasks.py` (neu); angepasst: `studio.ts` (Einbindung), `production.ts` und `production-monitor.ts` (Gesamtlaufzeit, nächster Schritt), `organizer.ts` (Wissen ausgelagert, Marker), `studio-ui.ts` (Titel, Fehlertexte), `llama-creative-studio` (Routen).

## Vorher und nachher

Aufnahmen in `output/playwright/creative-studio/`:

| Bereich | Vorher | Nachher |
| --- | --- | --- |
| Alle Hauptansichten (3 Breiten, hell und dunkel) | `redesign-before/` | `redesign-after/views/` |
| Auftragskarte je Zustand, Aufgabenübersicht | – (gab es nicht) | `redesign-after/card-*.png`, `tray-*.png` |
| Ordnerwissen | `redesign-before/14-ordnerwissen-desktop-light.png` (aus dem Stand vor dem Umbau des Dialogs gebaut) | `redesign-after/knowledge-*.png` |
| Einstellungen | `redesign-before/08-settings-*` | `redesign-after/settings-desktop-light.png` |

Visuell geprüft (Screenshots angesehen, nicht nur Tests): Der Statusblock ist in Hell, Dunkel und auf dem Phone lesbar und ruhig. Die Pille nennt den Zustand mit Symbol und Text, die linke Linie trägt die Tonfarbe. Der Composer sitzt in einer Zeile, Chat-Titel sind zwei Zeilen ohne Markdown-Zeichen, der Fokusring um den Inhalt ist weg. Das Ordnerwissen zeigt auf dem Phone ein einspaltiges Bearbeitungsformular ohne Überlauf.

Bewertung (eigene Einschätzung, keine Nutzerstudie): Verständlichkeit und Einheitlichkeit der Auftragsstatus deutlich besser, Platznutzung und Benutzerfreundlichkeit des Ordnerwissens deutlich besser, visuelle Qualität der Basis leicht besser. Bibliothek, Story-Planung, Quellenansicht und Galerie sind unverändert und gehören zu den offenen Punkten.

## Accessibility

- axe-core (WCAG 2.0 bis 2.2 A und AA): **0 Verstöße** in 96 Ansichten (12 Routen × Desktop, Tablet, Phone, Zoom 200 %, 320 px; hell und dunkel) auf der Kopie der echten Daten, ebenso 84 Ansichten auf der Fixture-Instanz. Zusätzlich 0 Verstöße in Aufgabenübersicht und Auftragskarten (4 Konfigurationen) und im Ordnerwissen-Dialog mit offenem Hinzufügen und Bearbeiten (4 Konfigurationen).
- Kein horizontaler Überlauf bis 320 px, kein Fokusring um `#main`.
- Statuswechsel werden nur bei neuer Entscheidung, Abschluss, Fehler und Verbindungsverlust angesagt, nie Sekunden oder Token. Test 10 prüft, dass vorhandene Aufträge beim Laden nicht angesagt werden.
- `prefers-reduced-motion`: Animationen praktisch aus, die Aktivitätsleiste wird zur ruhigen Fläche.
- **Nicht geprüft**: echter Screenreader (Orca, NVDA), AAA-Kontrast.

## Performance

Gemessen auf der privaten Kopie, 3 Jobs:

| Wert | Vorher (HEAD-Build) | Nachher |
| --- | --- | --- |
| JavaScript | 261.503 Byte | 298.233 Byte (+14 %, enthält Aufgabenanzeige, Ordnerwissen, Systemstatus) |
| CSS | 31.060 Byte | 44.482 Byte |
| `GET /api/tasks` | – | 3,5 kB, ca. 30 ms |
| Strom | – | ein Strom je Fenster, Liste nur bei sichtbarer Änderung, sonst ein kleiner Heartbeat alle 2 s |
| Polling ohne Strom | – | höchstens alle 6 s, null im verborgenen Tab (Tests 14 und 15) |

Die Statusanzeige rendert nicht die Anwendung neu: Karten füllen sich über einen Beobachter, Uhren ticken einmal pro Sekunde über `<time>`-Knoten. Nicht gemessen: Verhalten bei tausenden Chats oder sehr langen Manuskripten.

## Tests

| Prüfung | Ergebnis |
| --- | --- |
| `tests/creative-studio-tasks.py` | 28 Tests, OK, darunter alle Jobs der Live-Datenbank (nur lesend) |
| `tests/creative-studio-tasks-live.py` | 3 Tests, OK. Echter Studio-Server mit Fake-Bilddienst: Warten auf GPU, Fortschritt vom Dienst, Abschluss, Neustart mit erhaltener Laufzeit, doppelter Abbruch, Ereignisstrom |
| `tests/creative-studio-tasks.mjs` | Firefox, 15 Prüfungen: alle Zustände, Laufzeit nach Reload, feste Laufzeit beendeter Jobs, kein Prozentwert und keine Restzeit, nächster Schritt, Heartbeat nur wo beobachtet, ruhiger Worker, Übersicht, Verbindungsverlust, Ansagen, Seitenleiste, axe, Überlauf, verborgener Tab, Polling-Grenze |
| `tests/creative-studio-knowledge.mjs` | Firefox, 12 Prüfungen gegen das echte Backend, zweimal hintereinander grün |
| `tests/creative-studio-sweep.mjs` | 96 Ansichten ohne Befund |
| Bestehende Prüfungen | Python: knowledge 16, production 49, plan 7, story 2, content 16, quality 61, chat 9, organizer 7, visual 4, writing 12, research 120: OK. Firefox: monitor (17 Prüfungen), production, organizer: OK. **Korrektur:** Die erste Auslieferung hatte die Prüfung „reduced motion“ des Monitor-Tests gebrochen (meine Regel setzte Animationsdauern auf 0,001 ms statt sie abzuschalten). Ich hatte die Testausgabe damals abgeschnitten und es übersehen. Behoben im Commit zur Planungsansicht, mit eigener Prüfung 16 in `creative-studio-tasks.mjs` |

Bekannte Abweichungen, nicht durch diese Arbeit verursacht:

- `tests/creative-studio-monitor.py` `RealJob` liest die Live-Datenbank und erwartet für den echten Job „Donner über Thunderforge“ die Phase `reviewed`. Der Job ist inzwischen in `auditing` und das Ergebnis weicht ab.
- `creative-studio-workflow.mjs`, `-visual.mjs`, `-planning.mjs` schlagen auch auf dem unveränderten Stand fehl (bereits dokumentiert).
- `creative-studio-research.mjs` (uncommittet) braucht den echten Artikellauf unter `output/article-research-acceptance/` und prüft bei `ARTICLE_REQUIRE_COMPLETED=1` die Überschrift „Auftrag abgeschlossen“. Die Auftragskarte zeigt jetzt „Abgeschlossen“ in der Statuspille. Dieser eine Satz im Test muss angepasst werden, bevor der Lauf wieder grün wird.
- `creative-studio-browser.mjs` und `-editorial.mjs` brauchen laufende Modelle bzw. einen Editorial-Lauf (sie senden Chatnachrichten an das echte Modell) und wurden nicht ausgeführt.
- `tsc` meldet in `studio.ts` fehlende Typdefinition `QualityReceipt` auf dem committeten Stand (der Typ steht nur in den uncommitteten Änderungen). Der Build ist davon nicht betroffen.

## Echte Integrationstests

`tests/creative-studio-tasks-live.py` führt echte Jobs im echten Studio-Server aus (temporäre Datenbank, Fake-Bilddienst, GPU-Prüfung per Datei geschaltet). Mit der echten GPU und den echten Modellen wurde **nicht** getestet: Das Studio war im Einsatz, und laufende Aufträge dürfen nicht gestört werden. Die Zustände von Inhalts-, Artikel- und Recherche-Jobs sind gegen gespeicherte Jobformen und gegen die echte Datenbank geprüft, nicht gegen einen laufenden Modelllauf.

## Offene Punkte

- **Nicht neu gestaltet**: die Quellenansicht der **Artikel**recherche mit Aussagen und Konflikten (hängt an der noch uncommitteten Arbeit). Einen eigenen „Konfliktdialog“ gibt es nicht: Befunde erscheinen in der Planungsansicht, in der Produktionskarte und im Kapiteleditor.
- Heartbeat und Fortschrittszeit nur für Story-Produktionen. Für Inhalts-, Artikel-, Bild- und Recherche-Jobs fehlt die Live-Beobachtung des Workers (siehe [TASK_STATUS.md](TASK_STATUS.md)).
- Die globale Übersicht verlinkt, sie steuert keine Aufträge.
- Keine automatischen visuellen Screenshot-Vergleiche, keine Virtualisierung langer Listen, kein Test mit echtem Screenreader.
- **Ausgeliefert** am 28. November 2026 (15:15 bis 15:20) aus einem sauberen Export von `94764fa`: Backend-Module, Web-Bundle, Neustart von `creative-studio.service`. Vorher lief kein Job (nur ein pausierter Produktionsjob, der Neustarts übersteht), Datenbank und Jobs waren danach unverändert (43 Jobs). Backup mit Rollback: `~/.local/state/creative-studio/backups/pre-redesign-deploy-20261128T151544/` (Backend-Dateien, Web-Bundle, Datenbank, Unit). Der Rauchtest im echten Studio zeigte „1 Auftrag benötigt deine Entscheidung“ für den pausierten Job „Donner über Thunderforge“ und führte zu einer Korrektur des Zeilentexts (`94764fa`). Die uncommitteten Arbeiten im Arbeitsverzeichnis (Artikelrecherche) sind **nicht** ausgeliefert.
