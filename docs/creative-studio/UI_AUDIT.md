# UI-Audit des Creative Studios (28. November 2026)

Grundlage: Quellcode (`packages/creative-studio/web/src`), eine private Kopie der Live-Datenbank mit dem Repo-Code (Firefox, Playwright) und Screenshots aller Hauptansichten in Hell und Dunkel bei Desktop (1440 px), Tablet (820 px) und Phone (390 px). Die Aufnahmen stehen vor und nach der Umsetzung in `output/playwright/creative-studio/redesign-before/` und `redesign-after/`. Die Live-Instanz und die Modelle wurden nicht berührt.

## Architektur

Astro, statisch gebaut, eine Seite (`index.astro`), clientseitiges Routing über den Hash (`#chat/<id>`, `#library`, `#folder/<id>`, …). Kein UI-Framework: `studio.ts` rendert Markup-Strings in `#main`, `organizer.ts`, `editor.ts`, `production.ts` und weitere Module liefern Teilansichten. Styles liegen in `global.css`. Backend und Schnittstellen: `libexec/llama-creative-studio` (Python, `/api/*`), Jobs in einer Tabelle `jobs` mit den Diensten `production`, `chat_task`, `image`, `research`, `story`.

## Inventar

Priorität: **H** hoch, **M** mittel, **N** niedrig. Status: ✔ umgesetzt, ◐ teilweise, ○ offen.

| Bereich | Route / Komponente | Befund | Prio | Maßnahme | Status |
| --- | --- | --- | --- | --- | --- |
| Allgemein | `#main` | Roter Fokusrahmen um den ganzen Inhalt auf jeder Unterseite (programmatischer Fokus nach Navigation) | H | Kein Ring auf `#main`; Sweep prüft es | ✔ |
| Allgemein | Kopfzeile | Kein Hinweis auf laufende Aufträge. Wer den Chat wechselt, sieht den Auftrag nicht mehr | H | Aufgabenchip + Übersicht, Marker in der Seitenleiste | ✔ |
| Allgemein | Statussprache | Drei Karten, drei Wortschätze („Auftrag läuft“, „Bildauftrag läuft“, „Recherche pausiert“). Laufzeit nur in der Story-Produktion | H | Gemeinsamer Task-Vertrag und `TaskProgress` | ✔ |
| Navigation | Seitenleiste, Ordner, Menüs | Funktioniert, vollständig per Tastatur bedienbar. Kein Hinweis, welcher Chat arbeitet | M | Aktivitätspunkt am Chat | ✔ |
| Chat | Titel | Markdown-Zeichen im Titel (`**Thunderforge`), bis zu drei Zeilen in 52 px Schrift | M | Titel als Klartext, zwei Zeilen, kleinere Skala | ✔ |
| Chat | Composer | Auswahl „Tätigkeit“ und Werkzeugknopf brechen in eine zweite Zeile (Breitenrundung) | M | Einzeilig, `flex: 1` | ✔ |
| Chat | Auftragskarten | Ad-hoc-Titel, keine Laufzeit, kein „Als Nächstes“, kein Wartegrund (GPU, Modell) | H | `TaskProgress` in Bild, Recherche, Inhalt, Artikel; Produktion zeigt Gesamtlaufzeit und nächsten Schritt | ✔ |
| Chat | Markdown, Streaming, Nachrichtenaktionen | Tabellen erschienen als Rohtext, Zitate ohne Kennzeichnung, Streaming nur als „Antwort wird vorbereitet“, keine Aktionen an Nachrichten, Stopp nur als Symbol | H | GFM-Tabellen, Codeblöcke mit Kopieren, Zustand der Antwort, Aktionen, Stopp mit Text, Hinweise | ✔ |
| Ordnerwissen | Dialog „Ordnerwissen verwalten“ | Formular mit vier Feldern und einem Textfeld belegt die erste Bildschirmhälfte, interne Kategorienamen (`character`, `general`), „Bestätigen“ auch bei bereits bestätigten Einträgen, keine Suche, kein Bearbeiten, Löschen ohne Rückfrage, Bildstil als freies Textfeld | H | Neu: Übersicht nach Wert, Suche, Filter, einfaches Hinzufügen (Text, Datei, Referenz), Bearbeiten mit Versionsprüfung, Löschen mit Bestätigung, Bildstil als Auswahl mit 16:9 | ✔ |
| Ordnerwissen | Auffindbarkeit | Nur über das Ordnermenü („…“) | M | Knopf auf der Ordnerseite, Chip im Chatkopf öffnet das Wissen | ✔ |
| Story | Produktionsansicht, Kapitel, Audits | Ausführlich und getestet (Monitor). Es fehlten Gesamtlaufzeit und nächster Schritt | M | Beides ergänzt | ◐ |
| Story | Planungsansicht | Lange Liste eingeklappter `<dl>` im Browser-Standardlayout, Aktionen am Ende des langen Dialogs | M | Eckdaten-Kacheln, beschriftete Zeilen, Kapitelliste, sticky Aktionen | ✔ |
| Story | Planbearbeitung inkl. Story-Bibel | Schmaler Dialog, Textfelder mit fester Höhe abgeschnitten, Speichern am Ende | M | Breiter Dialog, gleiche Struktur wie die Ansicht, wachsende Felder, feste Aktionsleiste | ✔ |
| Story | „Geschichte planen“, Illustrationen prüfen, Bilder ansehen | Ein riesiges Bild je Eintrag hinter Aufklappern, Freigabe am Ende des Dialogs | M | Kachelraster, feste Aktionsleiste | ✔ |
| Story | Manuskript und Export | Titelbild in voller Breite, Downloads am Ende, kein Status je Datei | H | Status und Exportdateien oben, Lesespalte mit Kapitelliste, Exportstrip in der Produktionskarte | ✔ |
| Story | Dialoge der älteren Kapitelverwaltung (`story.ts`) | Schmale Dialoge, Textfelder mit fester Höhe, Knopfreihe ohne Gewichtung | N | Wie die Planung: Zeilen, Fortschritt, feste Leiste | ✔ |
| Artikel / Recherche | Auftragskarte | Eigene Statustexte, keine Laufzeit | H | `TaskProgress` (Abschnitte, Runden, Quellen, Pause-Gründe) | ✔ |
| Recherche | Quellenansicht | Rohe Linkliste in einem Aufklapper | M | Nummerierte Quellen mit Titel und Webseite, offene Fragen abgesetzt | ✔ |
| Artikel | Aussagen, Konflikte, Nachrecherche | Hängt an der uncommitteten Artikelrecherche | M | – | ○ |
| Bilder | Bildkarte | Statuswort ohne Laufzeit und Wartegrund | H | `TaskProgress` mit Modell, Format, Bildstil, GPU-Wartegrund, Prozent nur bei Meldung des Dienstes | ✔ |
| Bilder | Galerie, Bilddetails | Quadratische Kacheln mit abgeschnittenem Prompt-Anfang als Name, kleine Vorschau mit fünf gestapelten Knöpfen | M | 4:3-Kacheln, Bildunterschrift aus dem Motiv, Suche, zweispaltige Bildvorschau mit Daten und gruppierten Aktionen | ✔ |
| Bibliothek | `#library` | Schlichte Liste ohne Chatbezug und Suche, alle Dokumente „Kapitel“ ohne Zusammenhang | M | Gruppierung nach Chat, Suche, Artenfilter, Status und Version je Zeile | ✔ |
| Chats, Archiv, Papierkorb | `#chats`, `#archive`, `#trash`, `#folder/…` | Suchformular in vier Zeilen vor der ersten Zeile, Papierkorb mit rund 30 gleich aussehenden Zeilen ohne Filter, „Wiederherstellen“ nur im Menü, „Papierkorb leeren“ als erster Knopf, Auswahlleiste nur am Listenanfang, Leerzustände als nackter Satz | M | Zeilen mit Art, Ort und Datum, sichtbare Hauptaktion, Filter, mitlaufende Auswahlzeile, Leerzustände mit Erklärung | ✔ |
| Suche | `#search` | Keine Trefferzahl, kein markierter Treffer, Chats ohne Hinweis, ob Titel oder Nachricht getroffen hat, Formular in zwei Zeilen | M | Trefferzahl, Markierung, „Treffer in den Nachrichten“, Erklärung des Suchumfangs | ✔ |
| Einstellungen | `#settings` | Dienste hinter eingeklapptem „Dienste und Schreibprofile“ und einem Dialog | M | Systemstatus inline: Dienste mit Folgen für den Nutzer, Aufträge, Verbindung, Schreibprofile | ✔ |
| Technik | Verbindungsverlust | Nur in der Produktionsansicht | M | Global: letzter bekannter Stand, nie als Fehler | ✔ |
| Accessibility | alle Ansichten | Keine axe-Verstöße gefunden (96 Ansichten) | – | Dauerhafter Sweep-Test | ✔ |
| Responsive | alle Ansichten | Kein Überlauf bis 320 px, Zoom 200 % ohne Verlust | – | Sweep-Test | ✔ |

## Größte gefundene Probleme

1. Kein Überblick über laufende Arbeit und kein einheitlicher Statuswortschatz.
2. Der Laufzeit- und Fortschrittsbegriff existierte nur für Story-Produktionen.
3. Das Ordnerwissen verlangte Formulare und kannte interne Begriffe, Bearbeiten fehlte.
4. Optische Fehler an der Basis: Fokusring um den Inhaltsbereich, Markdown-Reste im Titel, umbrechender Composer.

## Nicht auditiert oder nicht getestet

- Echter Screenreader (Orca, NVDA): nur DOM-Semantik, Live-Bereiche und axe.
- Mehrere tausend Chats oder Kapitel: keine Lastmessung, keine Virtualisierung.
- Bildgenerierung mit dem echten Bilddienst: Die Zustände wurden mit einem Fake-Dienst und mit Datenbankjobs geprüft, nicht mit der GPU.
