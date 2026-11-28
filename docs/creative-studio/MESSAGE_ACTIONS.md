# Nachrichten bearbeiten und Antworten kopieren

Jede eigene Nachricht im Chat lässt sich nachträglich bearbeiten und erneut senden. Jede Studio-Antwort lässt sich kopieren. Die Bearbeitung löscht und verändert nichts: Die bisherige Fassung bleibt samt Antworten, Aufträgen und Dateien erhalten und ist über einen Versionsschalter wieder zu öffnen.

## Bedienung

| Aktion | Wo | Tastatur |
| --- | --- | --- |
| Bearbeiten (Stift) | an jeder eigenen Nachricht | Fokus auf den Stift, Enter |
| Speichern und senden | im Bearbeitungsfeld | Strg+Enter (Enter setzt einen Zeilenumbruch) |
| Abbrechen | im Bearbeitungsfeld | Escape |
| Kopieren | unter jeder Nachricht mit Text | Enter |
| Weitere Kopieroptionen | unter Antworten mit Markdown | Pfeil nach unten öffnet, Pfeile wählen, Escape schließt |
| Frühere/Spätere Fassung | an Nachrichten mit mehreren Fassungen | Enter |

Die Aktionen erscheinen mit Maus am Mauszeiger, bei Tastaturfokus und an der letzten Nachricht. Mit Touch (kein Hover) stehen sie immer da und sind 44 px groß.

### Bearbeiten

Der Stift ersetzt den Nachrichtentext durch ein Feld an derselben Stelle. Es übernimmt Markdown und Zeilenumbrüche unverändert und wächst mit dem Text bis zu 60 % der Fensterhöhe. „Speichern und senden“ ist erst aktiv, wenn sich der Text geändert hat; das verhindert versehentliche doppelte Aufträge. Wer mit geändertem Text abbricht, wird gefragt. Ohne Änderung schließt Escape sofort.

**Ungesendete Änderungen gehen nicht verloren.** Der geänderte Text wird beim Tippen im Browser (localStorage, pro Chat, 14 Tage) gespeichert. Wechselst du den Chat, lädst die Seite neu oder startest den Browser neu, öffnet sich der Chat mit dem Bearbeitungsfeld und dem Text („Ungesendeter Entwurf wiederhergestellt“, ohne den Fokus zu nehmen). Senden, Verwerfen und Abbrechen entfernen den Entwurf. Ein Entwurf zu einer Nachricht, die es nicht mehr gibt, oder mit dem Text der aktuellen Fassung wird still entfernt. Ist der Speicher des Browsers gesperrt, warnt der Browser beim Schließen oder Neuladen der Seite wie zuvor.

Beim Senden läuft die neue Fassung durch dasselbe Intent-Routing wie jede Nachricht im Eingabefeld. Das Studio startet also je nach Text eine Antwort, einen Bildauftrag, eine Recherche, einen Schreibauftrag und so weiter. Schlägt das Senden fehl, bleibt der bearbeitete Text im Feld, der Fehler steht dabei, und ein erneutes Senden ist möglich. Der Text im Eingabefeld unten bleibt von einer Bearbeitung unberührt.

### Laufende Aufträge

Vor dem Senden prüft das Studio den Stand aller Aufträge, die an der Nachricht und an den folgenden hängen (`GET /api/tasks/<id>`). Sind alle abgeschlossen, gescheitert oder abgebrochen, startet die neue Fassung einen eigenen Auftrag. Die alten Ergebnisse bleiben.

Läuft oder pausiert noch einer, erscheint ein Dialog. Nichts wird automatisch abgebrochen oder gelöscht:

- **Auftrag weiterlaufen lassen, neue Fassung als eigenen Auftrag starten.** Beide Aufträge bleiben getrennt.
- **Auftrag pausieren, neue Fassung starten.** Nur für Aufträge mit Pause (Recherche, Artikelauftrag). Der alte Auftrag wird angehalten und lässt sich auf seiner Karte fortsetzen.
- **Nicht senden, Auftrag unverändert weiterführen.** Der bearbeitete Text bleibt im Feld. Escape im Dialog bedeutet dasselbe.

Eine Story-Produktion (und Story-Planung) läuft pro Geschichte nur einmal. Für sie bietet der Dialog keine zweite Fassung an, sondern erklärt das und lässt die Bearbeitung offen. Startet das Backend aus einem anderen Grund keinen neuen Auftrag, speichert es auch keine neue Fassung; das Feld zeigt das mit dem Text an.

### Fassungen

Hat eine Nachricht mehrere Fassungen, zeigt der Schalter „Fassung 2 von 3“. Eine frühere Fassung erscheint mit ihren eigenen Antworten und Auftragskarten (Pause und Abbruch eines Auftrags bleiben dort bedienbar). Ihre Nachricht lässt sich kopieren, mit „In die Eingabe übernehmen“ weiterverwenden oder mit dem Stift **als Ausgangspunkt einer neuen Fassung** bearbeiten: Die neue Fassung ersetzt dann die aktuelle (`replaces` nennt die Fassung, aus der sie entstand), alle bisherigen Fassungen bleiben. Sie muss sich vom Text der aktuellen Fassung unterscheiden, sonst wiederholte sie nur deren Auftrag. Während der Bearbeitung ersetzt das Feld die Nachricht samt Versionsschalter. „Zur aktuellen Fassung“ führt zurück. Neue Nachrichten gehören immer zur aktuellen Fassung. Ist ein Auftrag einer früheren Fassung noch offen, steht das als Hinweis an der aktuellen Fassung.

### Kopieren

- Unter Antworten kopiert der Button den Antworttext als lesbaren Text und, wo der Browser es erlaubt, zugleich als formatierten Text für Editoren: Absätze, Listen mit Markern, Tabellen (mit Tabulatoren, ein Textverarbeitungs- oder Tabellenprogramm macht Zellen daraus), Links mit Adresse. Buttons, Statusanzeigen, Ids und Codeblock-Beschriftungen gehören nie dazu.
- Enthält die Antwort Markdown, öffnet der Pfeil daneben ein Menü: **Text kopieren** und **Als Markdown kopieren**. Die zweite Fassung ist der gespeicherte Quelltext, Zeichen für Zeichen.
- Eigene Nachrichten werden unverändert kopiert.
- Der Codeblock hat weiter seinen eigenen Button „Code kopieren“, der nur den Code kopiert.
- Nach dem Kopieren wird aus dem Symbol kurz ein Häkchen, und ein Screenreader hört „Antwort in die Zwischenablage kopiert.“ Verweigert der Browser die Zwischenablage, versucht das Studio den älteren Kopierweg. Klappt auch der nicht, steht „Kopieren nicht möglich“ neben den Aktionen, der Text ist markiert (Strg+C), und es gibt keine Erfolgsmeldung.

## Datenmodell

Der Studio-Chat speichert Nachrichten in `messages(id, session_id, role, content, meta, created)`. Dafür ändert sich nichts am Schema. Eine bearbeitete Nachricht ist eine neue Nachricht mit

```json
{"revision": {"group": "<Id der ersten Fassung>", "n": 2, "replaces": "<Id der bearbeiteten Nachricht>"}}
```

in `meta`. Die erste Fassung bleibt unverändert und trägt kein `revision`. Die **aktuelle Fassung** eines Gesprächs ist die Nachrichtenfolge, in der jede Revision den sichtbaren Eintrag ihrer Gruppe und alles ersetzt, was danach kam. Das ersetzte Stück ist die frühere Fassung. Dieselbe Regel steckt in `libexec/creative_studio_revisions.py` (Backend) und `web/src/lib/revisions.ts` (Browser).

Der Browser sendet während des Sendens einer bearbeiteten Nachricht in jeder Anfrage den Header `X-Studio-Revises: <Nachrichten-Id>`. `store_message` verknüpft damit die erste dabei gespeicherte Nutzernachricht, gleich über welchen Endpunkt (Dispatch, Schreiben, Bild, Recherche, Chat-Stream). Eine ungültige Id oder eine Id aus einem anderen Chat wird ignoriert, die Nachricht ist dann eine gewöhnliche neue Nachricht. Das Backend kennt keine zweite Fassung ohne gespeicherte Nachricht.

Planung und Briefings (`planning_source`, die letzten Autorennachrichten der Gliederung) und der Kontext der Modellanfragen aus dem Browser nutzen nur die aktuelle Fassung, damit sich zwei Fassungen derselben Nachricht nicht mischen. Die Suche findet Text aus allen Fassungen.

## Grenzen

- Bearbeitet werden kann nur in der aktuellen Fassung und in der gerade geöffneten früheren Fassung, und nur, solange keine Antwort läuft. Neue Nachrichten im Eingabefeld gehören immer zur aktuellen Fassung; eine frühere Fassung wird nicht „fortgesetzt“.
- Der Entwurf wird pro Chat nur einmal gehalten (die zuletzt bearbeitete Nachricht). Ein Text im Eingabefeld unten ist davon nicht betroffen und wird wie bisher nicht gespeichert.
- Das Bearbeiten einer frühen Nachricht verschiebt alle späteren Nachrichten und ihre Karten in die frühere Fassung. Dokumente, Bilder und Aufträge bleiben erhalten und stehen weiter in der Bibliothek und in der Auftragsübersicht der Kopfzeile.

## Tests

- `tests/creative-studio-revisions.py` (14): Revisionsregel, Header-Verknüpfung, Ablehnung ungültiger Ziele, einmal pro Anfrage, Planungskontext, zweiter Bildauftrag aus einer bearbeiteten Nachricht.
- `tests/creative-studio-message-actions.mjs` (19, Firefox): Bearbeiten kurz und lang, Abbrechen, Doppelklick, frühere Fassung, Bearbeiten ausgehend von einer früheren Fassung, ungesendeter Entwurf (Chatwechsel, Neuladen, Neustart, Senden, Verwerfen, veraltet), Bildauftrag, laufende Aufträge (Weiterlaufen, Pausieren, Story-Produktion, Fehler), Kopieren (Text, Markdown, Code, sehr lang, Fehler, Fallback), Touch und Telefon, Tastatur, axe in Hell und Dunkel, Neustart des Browsers.
- Aufruf: `python3 tests/creative-studio-production.py --serve-fixture 18712`, dann `NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18712 node tests/creative-studio-message-actions.mjs`.
