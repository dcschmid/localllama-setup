# Changelog

## 2026.12-story-quality-gates - Kontinuität, Rennergebnisse, Ende, Muster und Exportpaket in der Story-Pipeline

- Neu: **Continuity Gate** nach jedem fertigen Kapitel (Figuren, Orte, Zeitfolge, frühere Ereignisse, Schäden und Reparaturen, Beziehungen, offene Stränge, Weltregeln). Befunde brauchen
  ein exaktes Zitat und die frühere Stelle, werden unabhängig verifiziert und laufen in den bestehenden Korrekturlauf (höchstens zwei Revisionen, Original bleibt als Version erhalten).
  Ein **Story-Zustandsregister** trägt Verletzungen, Schäden, Reparaturen, Beziehungen und das Starterfeld in die Prüfung der nächsten Kapitel.
- Neu: **optionaler Rennergebnis-Auditor** nur für Rennstories: deterministische Wertung (Riff-Racers-Punkte 25-20-16-13-11-9-7-5-4-3-2-1, DNF/DSQ 0, Tie-Break), Rennsieger ungleich Meister,
  versprochene aber nicht entschiedene Meisterschaft ist ein bestätigter Blocker, der Korrekturlauf schreibt einen kurzen Schlussabsatz mit dem berechneten Meister. Ohne Regeln werden keine Punkte erfunden.
- Neu: **Ending Gate** (sieben Fragen, offenes Ende nur wenn beabsichtigt) und **Muster-Audit** über alle Kapitel (Hinweise, keine automatische Umschreibung, Leitmotive ausgenommen).
- Neu: **Paketprüfung** der Exporte (Bilddateien vorhanden, PNG vollständig, relative Pfade im Paket, richtige Kapitelzuordnung); ein fehlendes oder defektes Bild wird einmal gezielt neu erzeugt, die Geschichte nicht neu geschrieben.
- Neu: **Qualitätsbericht** mit neun Prüfungen (PASS / WARNING / FAIL / NOT CHECKED) im Produktionsfenster. Ein nicht gelaufener Bereich ist nie PASS.
- Neu: Referenz `tests/fixtures-story/test2.mdx` (unverändert, Prüfsumme), `tests/creative-studio-storyqa.py` (58 Tests), `tests/creative-studio-storyqa-real.py`, `tests/creative-studio-mdx-view.mjs` (Firefox-Prüfung des MDX).
- Behoben (echter Lauf auf `test2.mdx`): Das Muster-Audit wurde bei drei Kapiteln abgeschnitten (`story_output_truncated`), die Antwort ist jetzt begrenzt. Zwei bestätigte Blocker waren keine Widersprüche
  (eine Dialogwiederholung und eine Lücke, die das Modell selbst „not a contradiction“ nannte); Filter und Prompt unterscheiden jetzt Widerspruch von Lücke und Stil.
- Behoben (echter Dreikapitellauf): Der Patch-Validator lehnte jede Zahlenkorrektur ab („2.4 → 2.1 seconds“, „Three → Four karts“); jetzt darf ein bestätigter Kontinuitätsbefund Zahlen ändern, die er selbst nennt.
  „Her first championship point“ gilt nicht mehr als versprochene Meisterschaftsentscheidung.
- Echte Läufe mit Qwen4 Unbound (isolierte Instanz): Gates auf `test2.mdx` (Meisterschaft unentschieden, berechnet Rhythm Kaur 65 / Zoe Volt 45 / Mika 41), Einkapitellauf von Planung bis Export
  vollständig mit Qualitätsbericht und Firefox-Viewer, Dreikapitellauf nach Autorenkorrekturen in Kapitel 3 bewusst beendet. Belege: `docs/results/story-quality/`.
- Unverändert: Pipeline-Reihenfolge, Checkpoints, Wiederaufnahme, Modell (Qwen4 Unbound), `QUALITY_VERSION`. Details: `docs/creative-studio/STORY_QUALITY_GATES.md`.

## 2026.12-qwen4-unbound-v1.3 - llama.cpp b13171, Qwen4 Unbound v1.3

- Aktualisiert: llama.cpp **b13171** (Commit `88405c1af`, 2026-12-11) statt b13085, nativ gebaut, `current` zeigt darauf; b13085 und b12628 bleiben für den Rollback liegen.
- Aktualisiert: Modell **Qwen4-35B-A3B-Unbound v1.3** (HF-Revision `9d7d7a9d`), Shard 1 neu (23.227.867.840 B, SHA-256 `334a8508…8c255`), Shard 2 byteidentisch zu v1.2. Dateinamen tragen jetzt `-v1.3-`; die v1.2-Dateien wurden gelöscht (Rückkehr auf v1.2 nur per neuem Download).
- Tests und offene Punkte: `docs/QWEN4-UNBOUND.md`, Abschnitt „Update 2026-12-12“.

## 2026.12-qwen4-unbound - llama.cpp b13085, Qwen4 Unbound als einziges Modell

- Neu: llama.cpp **b13085** (Commit `aa16847d7`), nativ mit CUDA 13.4 aus den gepinnten Quellen gebaut (`libexec/llama-build`,
  `packages/llama.cpp.lock`, Web-Oberfläche aus den Quellen mit dem gepinnten Node). `current` zeigt darauf, der Build b12628 bleibt für den Rollback liegen.
- Neu: **Qwen4-35B-A3B-Unbound Q4_K_M** (zwei GGUF-Dateien, 37,3 GB, Revision und SHA-256 gepinnt) ist das einzige aktive Modell. Ein Router-Preset
  `qwen4-unbound` mit 262144 Kontext, 8192 Ausgabe, ein Slot, `fit off`; alle Rollennamen (`research-code`, `research`, `story`, `creative-writing` ...) sind Aliase.
- Geändert: Studio-Register mit einem aktiven Modell; HauhauCS, Gemory, Vain, Vesper und Orion bleiben als zurückgezogen lesbar (Chats und Vergleiche unverändert,
  gespeichertes `writer_model` bleibt, wird beim nächsten Lauf auf Unbound abgebildet). Der Modellvergleich ist abgeschaltet, solange nur ein Modell aktiv ist.
- Geändert: Illustrationen der Story-Pipeline entladen das Modell, sobald kein Slot mehr arbeitet (eine Instanz bleibt sonst geladen). Wiederholungsstrafe auf höchstens 1,05.
- Entfernt: Setup-Pfade `--download-cuda`, `--cuda-lib-dir`, `--writing-candidates`, `--coding-candidates` (die Presets dafür gibt es nicht mehr).
- Behoben: `install_file` und `link_to` in `setup.sh` scheiterten bei jeder neuen Datei (doppeltes `--`); eine Neuinstallation konnte nie durchlaufen.
- Behoben (echter Dreikapitellauf mit Unbound): Planungs-, Import-, Reparatur- und Szenenschemas begrenzen die Feldlängen jetzt im Schema
  (`maxLength`), statt nach der Antwort mit `story_input_invalid` zu scheitern; der Szenen-Prompt verlangt wörtliche Rede, wenn Figuren zusammen sind.
- Behoben: `setup.sh doctor` lehnte `--spec-type none` im Preset ab; geprüft wird jetzt, dass Speculative Decoding ausdrücklich `none` ist.
- Behoben: `llama-cpp-mcp.service` lief seit dem System-Update auf Python 3.15 in einer Neustartschleife, weil das Gateway-venv noch Pakete für 3.14 enthielt. `setup.sh install` baut das venv jetzt neu (hash-gepinnt, `requirements.lock`), sobald `import mcp_proxy` scheitert, und legt das alte als `mcp-http-v0.15.0.stale-<Zeitstempel>` beiseite.
- Neu: `./setup.sh rollback` (`libexec/llama-rollback`), vor jedem Wechsel des Builds legt `setup.sh` einen Schnappschuss an.
- Neu: `GGML_CUDA_NO_PINNED=1` in `llama-cpp.service` nach einem NVIDIA-Treibervorfall am 08.12. (Ursache offen, siehe `docs/QWEN4-UNBOUND.md`).
- Tests: `creative-studio-single-model.py` (6), Anpassungen in `creative-studio-models.py` und `-production.py`, `qwen4-profile-check.py`, `llama-256k-check.py`
  (jetzt mit natürlichem Text), `llama-tuning.py`, `llama-resources.py`, `writing-briefs-run.py`. Messwerte: `docs/QWEN4-UNBOUND.md`.

## 2026.12-plan-conflict - Entscheidung bei Planungswiderspruch, veraltete Karte behoben

- Behoben: Ein Planungsauftrag, der wegen eines ungelösten Widerspruchs anhält (`pause_reason: canon`), liess die Karte im Chat veraltet auf „läuft“ stehen. Ursache: Die Darstellung
  behandelte die Widerspruchssätze als strukturierte Befunde und warf einen Fehler; die Karte blieb auf dem letzten bekannten Stand. Jetzt zeigt sie die Widersprüche im Klartext.
- Neu: Der Widerspruch ist eine Entscheidung („Deine Entscheidung ist nötig“): „Plan mit diesem Hinweis überarbeiten“ (genau eine weitere Korrekturrunde, optionaler Hinweis, der Widerspruch und der Hinweis
  stehen im Auftrag) oder „Widerspruch übergehen und Plan übernehmen“. Beides steht in `author_decisions` des Auftrags. Ein bloßes „Fortsetzen“ wird mit `production_decision_required` abgelehnt,
  weil es nur dieselbe Prüfung wiederholen würde.
- Neu: Kann eine Karte nicht gezeichnet werden, ersetzt eine Meldung den alten Stand; ein Herzschlag mit abweichendem Status lädt den Auftrag neu.
- Tests: `creative-studio-production.py` (drei neue Fälle: Entscheidung, Übergehen, Überarbeiten mit Hinweis).

## 2026.11-editorial-en - Englische Redaktionsprüfung

- Neu im zentralen Skill `human-writing` 1.4.0 (`~/dev/github/skillset`): `hw_repetition` (Wiederholungs- und Generation-Collapse-Erkennung, Kehrreim gegen Schleife), `hw_fidelity` (Gegenprüfung einer
  Überarbeitung: Zahlen, Namen, wörtliche Rede, Reihenfolge, Wortschatz, Länge, Wiederholung), `hw_variant` (amerikanisch oder britisch), mehr englische Muster (gestapelte Verstärker, selbstbeantwortete Fragen,
  erbauliche Schlusssätze, Standardgefühle, Gedankenstrich-Dichte, „paradigm shift“, „rich tapestry“, „delve“, „leverage“ …), dichtebasierte Bewertung (Test E von 98 auf 17 von 100, ein kollabierter Text auf 10) und
  `references/editorial-profiles-en.md`.
- Neu in der Studio-Pipeline (Version 2): Wiederholungsschutz vor dem Audit (ein kollabierter Text wird nicht bearbeitet, kostet keinen Modellaufruf, Receipt `status: generation_failed`), Gegenprüfung jeder Korrektur
  mit `hw_fidelity` (harter Fehler verwirft die Korrektur, das Original bleibt), mechanische Reparatur gemischter Schreibweise, strukturierter Bericht (`receipt.report`: Dimensionen, Befunde mit Stelle, Problem, Begründung,
  Schweregrad und Vorschlag; nicht Messbares steht als „nicht gemessen“ da).
- Neu: Generation-Collapse-Schutz im Chat-Stream (Abbruch, Text bleibt, Hinweis), in Schreibaufträgen (ein ruhiger zweiter Versuch, dann Fehler `generation_collapse`) und im Modellvergleich (Abbruch, Lauf `failed`, Text
  und Diagnose bleiben, kein stiller zweiter Versuch).
- Geändert: Der Audit eines Modellvergleichs läuft nur mit Regeln (kein Modell, keine GPU) und die überarbeitete Fassung nutzt die Pipeline; beides liegt als Variante neben dem unveränderten Original. Der Prüfer ist wählbar
  (`CREATIVE_STUDIO_AUDITOR`, Parameter `auditor`). Die Chat-Karte zeigt Prüfbericht, „Original ansehen“ und „Unterschiede“.
- Geändert: Die Gegenprüfung vergleicht mit dem Originaltext des Laufs (nicht mit dem Zwischenstand): zwei Durchläufe dürfen zusammen nicht mehr als 25 % kürzen (Ziel 10 %); Orion-Test-E vorher −44 %, jetzt Durchlauf 2 abgelehnt.
- Dokumentation: `docs/creative-studio/QUALITY_PIPELINE.md` (englische Redaktionsprüfung, Ergebnisse der echten Läufe: 15 Texte, zwei Prüfer, beide 15/15). Tests: `creative-studio-editorial-en.py` (17), Skill `tests/test_repetition_fidelity.py` (34), `creative-studio-editorial-real.py` (echte Läufe, Rohdaten in `docs/results/editorial-quality/`).
## 2026.11-model-comparison - Fünf Gemma-4-Modelle wählbar, Modellvergleich im Chat

- Neu: Drei weitere Gemma-4-26B-A4B-Modelle (Vain, Vesper, Orion; zusammen 51,6 GB, Revision, Größe und SHA-256 gegen Hugging Face geprüft) neben HauhauCS und Gemory.
  Presets `vain`, `vesper`, `orion` mit demselben festen 256K-Profil (`fit off`, kein Verkleinern des Fensters). `./setup.sh install --writing-candidates` installiert sie reproduzierbar.
- Neu: Modellwahl im Chat („Modell“ neben „Tätigkeit“): ein Modell als Standard je Chat, gespeichert mit dem Chat. „Automatisch“ lässt die Rollenmodelle des Studios arbeiten. Ein Wechsel ändert keine
  Nachricht und kein Dokument.
- Neu: Modellvergleich im Chat („Compare all five models using this story prompt: …“, „Run this brief with Gemory, Vain and Orion“, „… blind“): dieselbe Anfrage, dieselben Sampling-Werte, je Modell das eigene
  Chat-Template, die Modelle nacheinander (vorher entladen, Speicherfreigabe und 262.144-Tokens-Kontext geprüft, nie verkleinert). Originaltexte, Auftrag, Parameter, Tokens, Tokens/s, Prompt-Verarbeitung, Ladezeit, Spitzen für
  RAM und VRAM, Lizenz- und Uncensored-Status werden dauerhaft gespeichert (Schema 10). Blindmodus mit Aufdecken, Bewertung 1 bis 5 je Kriterium getrennt von automatischen Messwerten, Human-Writing-Audit und überarbeitete
  Fassung getrennt vom unveränderten Original. Fünf feste englische Testaufträge A bis E (versioniert).
- Geändert: Auto-Compaction bei 85 % behält Systemnachrichten (Ordnerwissen, Story-Bibeln, Figurendaten) wörtlich und fasst mit dem Modell des Chats zusammen, statt ein anderes Modell zu laden.
- Geändert: Solange ein Vergleich läuft, lehnt der Chat neue Nachrichten ab (`comparison_running`), statt das Modell unter dem Vergleich zu wechseln.
- Neu: Dialog „Modelle“ (Werkzeugoptionen): Register mit Dateistatus, Prüfsumme (auf Knopfdruck), Router- und 256K-Stand, Lizenz-, Freigabe- und Uncensored-Status, und ein Favorit als Standard für neue Chats.
- Behoben: Ein endgültig gelöschter Chat ließ seine Bildversionen zurück (`image_versions` ohne Chat). Sie werden jetzt mit dem Chat entfernt, die Dateien räumt `imageedit.sweep` danach auf. Bereits entstandene
  Waisen wurden nicht angefasst.
- Behoben: Die Chat-Liste zeigte den Ordnernamen nicht, wenn sie vor der Navigation fertig war (vorhandene Wettlaufbedingung); sie lädt die Ordner jetzt selbst nach.
- Dokumentation: `docs/creative-studio/MODEL_COMPARISON.md`, `docs/MODEL-LICENSES.md` Abschnitt 4, `docs/MODELS.md`.
- Tests: `creative-studio-models.py` (31, Fake-Router), `creative-studio-models.mjs` (12 Firefox-Prüfungen mit axe), `creative-studio-models-real.py` (echte Läufe).
## 2026.11-image-edit-local - Lokale Bildänderungen statt Neugenerierung

- Behoben: Eine Änderung an einem benannten Teil des Bildes („den dunkelblauen Becher in einen gelben“) wurde als Lichtänderung gelesen (Wörter wie „Lichtreflexionen“, „Schatten“, „Farbe“) und lief als
  `img2img` über das ganze Bild. Personen veränderten sich, der Becher blieb blau, die Karte meldete „fertig“. Ursache und Beleg: `docs/creative-studio/IMAGE_EDITING_ACCEPTANCE.md`, Abschnitt 6.
- Neu: Die Absichtserkennung unterscheidet lokale Farbänderung, lokales Inpainting, globale Änderung und einfache Operationen. Ein benannter Gegenstand macht die Änderung lokal. Ohne Markierung fragt das Studio
  („Diese Änderung benötigt eine Bereichsauswahl“) und erzeugt nie still das ganze Bild neu; die globale Neugenerierung ist eine ausdrückliche, gekennzeichnete Wahl.
- Neu: `libexec/creative_studio_imagelocal.py` (NumPy und Pillow, kein Bildmodell, keine GPU): Farbe einer markierten Fläche ändern (Licht, Schatten und Oberfläche bleiben, nicht markierte Pixel bleiben
  Byte für Byte erhalten, Wunschfarbe wird am fertigen Bild gemessen), Freistellen mit echtem Alpha-Kanal, Drehen, Spiegeln, Skalieren, Zuschneiden. Farbwörter deutsch und englisch, `#rrggbb` und eine
  manuelle Farbauswahl, wenn der Satz keine Farbe nennt. „Andere Farbe“ wiederholt die Änderung auf derselben Markierung.
- Geändert: `inpaint`-Ergebnisse werden in Originalauflösung mit dem Original zusammengesetzt (weicher Rand nur innerhalb der Markierung). Außerhalb der Markierung weicht kein Pixel ab; Pixel außerhalb
  entscheiden über „fehlgeschlagen“.
- Geändert: Die Prüfung trennt „technisch geprüft“ und „Inhalt“. Modellergebnisse sagen ausdrücklich „Inhalt nicht automatisch geprüft“; nur lokale Verfahren messen den Inhalt. Bei lokalen Änderungen gibt es kein
  „Stärker ändern“ und keinen neuen Seed. Karte: Gewünschte Änderung, Originalbild, Bearbeiteter Bereich, Ergebnis, Vorher/Nachher.
- Voraussetzung neu: NumPy (`python3-numpy`) für die lokalen Verfahren; `doctor` meldet es. Ohne NumPy lehnt das Studio diese Änderungen mit Begründung ab. Keine neue Migration.
- Tests: `creative-studio-imageedit.py` (90), `creative-studio-imageedit.mjs` (34), `creative-studio-imageedit-real.mjs` (A bis E), `creative-studio-imageedit-pixels.py` (unabhängige Pixelmessung).
## 2026.11-image-edit - Bilder im Chat bearbeiten

- Neu: Bilder anhängen (Dateiauswahl, Drag-and-drop, Zwischenablage; PNG, JPEG, WebP), per Freitext bearbeiten und das Ergebnis im Chat sehen. Echte `img2img`-
  und `inpaint`-Aufträge im lokalen Bilddienst über dessen Studio-API (Upload, Katalog, Warteschlange, Idempotency-Key). Es gibt keine zweite Engine und keine Änderung
  am Bilddienst. Ein Preset (Atelier-Stil oder Visual Profile) ist freiwillig, „Kein Preset“ ist die Vorgabe.
- Nur Modi mit lokalem Verifikationsbeleg werden benutzt. Ein Preset behauptet nie, bearbeiten zu können, wenn sein Modell es nicht kann. Transparenz und Bildbeschreibung
  werden begründet abgelehnt, lokale Änderungen ohne Markierung fragen nach einer Fläche.
- Masken-Editor (Pinsel, Radierer, Größe, Rückgängig/Wiederholen, Löschen, Zurücksetzen, Zoom, Verschieben, Vorschau, Tastaturbedienung). Die Maske wird mit demselben
  Zuschnitt wie das Bild auf die Auftragsgröße abgebildet.
- Originale bleiben unverändert (privater Speicher, Modus 0600). Jede Bearbeitung ist eine Version im Baum mit Eltern, Anweisung, Preset, Modell, Modus, Größe, Seed und
  Parametern. Vergleich nebeneinander oder als Schieberegler, Download je Version, „Erneut bearbeiten“, „Stärker ändern“, „In Bibliothek öffnen“.
- Prüfungen des Ergebnisses (Datei, Größe, nicht leer, Modus, Vorlage, bei Inpainting: Pixel außerhalb der Maske unverändert). Keine Anatomie- oder Qualitätsprüfung.
- Sicherheit: Typ aus dem Inhalt, Größen- und Pixelgrenzen, Schutz vor Dekompressionsbomben, EXIF-Ausrichtung und Entfernen aller Metadaten, keine Dateinamen als Pfade.
- Neu: `libexec/creative_studio_imageedit.py`, Migration (Tabellen `image_files`, `image_versions`), Routen `/api/chat-images`, `/api/images/edit`, `/api/images/edit-options`,
  `/api/sessions/<id>/image-versions`. Der Bildstatus kennt den Zustand `validating`.
- Tests: `creative-studio-imageedit.{py,mjs}`, `creative_studio_atelier_fake.py`, `creative-studio-imageedit-real.mjs` (echte GPU). Dokumentation:
  `docs/creative-studio/{IMAGE_EDITING,IMAGE_EDITING_ACCEPTANCE}.md`.

## 2026.11-ui - Einheitlicher Auftragsstatus und überarbeitete Oberfläche

- Neu: `libexec/creative_studio_tasks.py` bildet Story-Produktionen, Inhalts-
  und Artikelaufträge, Bilder und Recherchen auf einen gemeinsamen Statusvertrag
  ab (14 Zustände, verifizierte Zählung, persistierte Zeitpunkte, nächster
  Schritt, Wartegrund, Benutzeraktion). `GET /api/tasks`, `/api/tasks/<id>` und
  `/api/tasks/events` (Server-Sent Events mit Heartbeat).
- Oberfläche: dieselbe Statusdarstellung in jeder Auftragskarte, Aufgabenchip
  mit Übersicht in der Kopfzeile, Marker am Chat in der Seitenleiste.
  Verbindungsverlust wird nie als fehlgeschlagener Auftrag gezeigt.
- Ordnerwissen neu gestaltet (Übersicht, Suche, Hinzufügen, Bearbeiten,
  Bildstil-Auswahl). Systemstatus in den Einstellungen. Roter Fokusrahmen um den
  Inhaltsbereich, Markdown im Chat-Titel und der umbrechende Composer behoben.
- Listen und Suche (Chats, Archiv, Papierkorb, Ordner, Suche): Zeilen mit Art,
  Ordner und Datum, sichtbare Hauptaktion, Filter, Auswahlzeile mit den
  Aktionen der Auswahl, Trefferzahl und markierte Treffer in der Suche.
- Tests: `creative-studio-tasks.{py,mjs}`, `creative-studio-tasks-live.py`,
  `creative-studio-lists.mjs`,
  `creative-studio-knowledge.mjs`, `creative-studio-sweep.mjs`. Dokumentation:
  `docs/creative-studio/{TASK_STATUS,DESIGN_SYSTEM,UI_AUDIT,REDESIGN_REPORT}.md`.

## 2026.11-monitor - Produktionsansicht mit Live-Aktivität

- Die Produktionskarte im Story-Chat zeigt den Zustand nur noch aus dem
  gespeicherten Jobstatus. Ein fehlgeschlagener Job meldete zuvor „Kapitel 2
  wird verbessert“, weil die Überschrift aus dem Schrittnamen `reviewed`
  entstand. Jetzt: Fehlgeschlagen, mit Ursache, Wortzahlen und Checkpoint.
- Neu: `libexec/creative_studio_monitor.py` (abgeleiteter Zustand, Kapitel-
  Teilschritte, Zähler, Wortzahl-Befund aus dem gespeicherten Text,
  Aktivitätsverlauf aus `result.events`) und
  `libexec/creative_studio_activity.py` (Heartbeat des Worker-Threads,
  Modellanfrage mit Slot-Fortschritt aus `/slots`, Health `ok/waiting/quiet/
  stalled/worker_down` mit schrittspezifischen, konfigurierbaren Schwellen
  über `CREATIVE_STUDIO_ACTIVITY`).
- `GET /api/production/jobs/<id>` liefert `monitor`. Neu:
  `GET /api/production/jobs/<id>/events` (Server-Sent Events), im Browser mit
  Polling-Fallback und Verbindungsstatus. Ein Verbindungsverlust bricht keinen
  Job ab.
- Szenenerweiterung speichert die Ursache jedes verworfenen Versuchs und nennt
  sie dem nächsten Versuch.
- UI: `production-monitor.ts`, breite Zweispaltenansicht auf Desktop,
  einspaltig mobil, Aktionen je Zustand, keine Retry-Knöpfe während eines
  laufenden Schritts, gesperrte Mehrfachklicks, ruhige Live-Ansagen.
  `docs/creative-studio/PRODUCTION_MONITOR.md`.
- Tests: `tests/creative-studio-monitor.py` (28 Fälle, inkl. echter Job
  „Donner über Thunderforge“ auf einer read-only-Kopie) und
  `tests/creative-studio-monitor.mjs` (Firefox: 14 Szenarien, Layout, axe,
  Tastatur, echter Job).

## 2026.11-knowledge - Ordnerwissen (optional, ordnergebundenes Weltwissen)

- `libexec/creative_studio_knowledge.py` + Migration: Ordnergebundenes Wissen
  (`knowledge_entries/-versions/-suggestions` in `studio.sqlite3`) mit
  Bestätigungsstufen (confirmed/reference/idea/unresolved), Versionierung mit
  Restore, Vorschlagswarteschlange und Markdown-/JSON-Export. Bestehende
  Ordner/Chats/Daten unverändert; leere Ordner funktionieren wie bisher.
- Vererbung an Unterordner (nächste Ebene gewinnt, bestätigte Gleichtitel-
  konflikte werden als ungeklärt gemeldet statt stillschweigend aufgelöst);
  keine Übertragung zwischen unabhängigen Ästen; Purge-Cascade mit dem Ordner.
- Selektive Injektion (Keyword-Relevanz + Budget, Ideen nie) in freien Chat,
  Schreib-Aufträge, Guided Writing, Story-/Produktions-Kanon (per
  Jobstart-Snapshot eingefroren) und Planungsschnappschuss; etablierte
  Kapitel-Fakten landen nur als Vorschlag, nie automatisch im Kanon.
- Visuelles Standardprofil pro Ordner; greift nur bei unberührten
  Story-Profilen (`version == 0`), autorisierte Profile gewinnen, andere
  Geschichten bleiben unverändert.
- UI: Ordner-Menü „Ordnerwissen verwalten“ (Übersicht, Bearbeiten,
  Vorschläge, Profil, Export); Chat-Hinweis über `GET /api/folders/hint`.
  `docs/creative-studio/FOLDER_KNOWLEDGE.md`.
- `tests/creative-studio-knowledge.py` (15 Fälle, inkl. Riff-Racers-Umlauf:
  Thunderforge nach Import `reference`, Neustart-Persistenz); Organizer-,
  Story-, Chat-, Produktions- und Writing-Suiten grün.

## 2026.11-creative - Creative Studio rollout completed, ladder proof, QA smoke

- Two-model production verified in place (no downloads): HauhauCS QAT
  research-code sha 3c131334…d73c, Gemory story sha 4991d114…4442, both equal
  their HF LFS OIDs; licenses documented in MODEL-LICENSES.md (gemma tag /
  apache-2.0).
- `tests/gemma4-256k-check.py --ladder`: proportional-probe ladder added;
  results in docs/results/*-256k-ladder.json. Verdict stays BLOCKED with a
  measured cause: both GGUFs ship hybrid attention (25/30 full layers,
  sliding_window 1024, KV 512/256 B) - byte-verified from metadata, not
  config. f32 KV at 256K OOMs on 8 GiB (measured); q8_0 stays.
- docs/PERFORMANCE.md rewritten to the two-model production knobs + measured
  prefill 93-97 t/s / decode 30.1/33.5 t/s; trio-era numbers kept as history.
- Open WebUI: `libexec/owui-migrate-creative-studio.py` (idempotent, python
  backup) registered Research & Analysis 256K / Creative Writing DE/EN 256K
  roles on the live aliases and repointed the orphaned riff-racers base
  (hemmingway -> story). Nine legacy GGUF weights deleted same day on user
  release over the open Dual-PASS gate (~101 GB freed; SHA list in
  ~/restore/2026-11-24-gemma4-256k-migration/models-sha256.txt, re-download
  via packages/models.tsv pins + setup.sh --download-models).

## 2026.11-studio - Local Creative Studio (opt-in) on the existing stack

- `libexec/llama-creative-studio` + `packages/creative-studio/web`: writing,
  deep research, image queue and game-design studio on 127.0.0.1:8700 —
  separate UI over the router/image-service/skills, base install unaffected.
- lifecycle over `./setup.sh creative-studio …` (install/update/serve/status/
  doctor/test/backup/restore/uninstall, data kept by default), systemd user
  unit + KDE starter; research dossiers land in the Recherche project, worker
  failures now settle as `failed` (no retry loop).
- `tests/creative-studio.py`: API-contract suite (runs live, no GPU);
  `tests/unit.sh` stays green untouched.

## 2026.11-gemma256 - Production profiles at the native 256K ceiling

- research, deep-research, creative-writing, human-writing/-rewrite/-audit:
  ctx 32768/16384 -> 262144, KV q8_0 -> q4_0, n-predict 8192 (Gemma 4 states
  256K for medium sizes; auto-fit keeps the 5070 in budget - measured 6573
  MiB research / 6553 MiB writing at load, no OOM).
- setup.sh: models.ini becomes a managed-synced file (backup on change like
  the candidate track) instead of aborting with "existing file differs".

## 2026.11-phai - Phai-A1-35B-1M joins the coding track on b12628

- coding-phai-256k: Phai-A1 35B A3B 1M, MXFP4_MOE with embedded MTP weights
  (prithivMLmods/Phai-A1-35B-1M-MTP-Repacked rev a3c7b4d8, apache-2.0,
  sha256 a59ab81d…, 20.26 GB). Native 262144, n-predict 8192, cpu-moe, Q4_0
  KV, sampler temp 1.0/top-p 0.95/top-k 20. Preset, TSV (five candidates,
  about 70 GB), router allowlist, Pi store/enabledModels, doctor, tests.
- Engine bump llama.cpp b12503 -> b12628 (commit 8a97fa98a, CUDA 12.8 build,
  SHA-256 pinned, current link switched, b12503 kept for rollback): needed
  for --spec-type draft-mtp; MXFP4 CUDA kernels load verified.
- Measured: router cold 28.9/24.2 t/s prefill/decode, VRAM 5197 MiB;
  retrieval 3/3 at 8K/32K/64K/128K; MTP A/B (n=512, 16K) 37.0 vs 39.2 t/s -
  no gain at temp 1.0, MTP stays off in the preset. Native MoE expert cache
  flags absent in b12628 (documented BLOCKED upstream-side).

## 2026.11-presets - Self-describing preset ids and native context ceilings

- Preset ids now carry model family and size: coding-cyber-tiel-35b (was
  coding-long-256k), coding-mellum-12b, coding-lfm-24b, coding-ornith-9b,
  coding-kat-35b (were candidate-*); production research/writing profile
  names stay stable (they share names with the research subnet, services,
  and the human-writing skill path). Renamed across presets, router, sandbox,
  manifests, doctor, tests, benchmarks, and docs.
- Presets now cap at each model's native context ceiling instead of a flat
  262144: Mellum2.1 and LFM2.5-24B are 131072 by model card (the old presets
  overran the trained length); qwen35moe (Cyber-Tiel, KAT-Coder) and
  Ornith-1.5 keep 262144. Router allowlist, Pi model store, manifest, and
  tests follow.

## 2026.11-candidates-slim - Coding candidate track trimmed to four models

- Dropped candidate-k2-horizon (K2 Horizon 7B) and candidate-lfm8 (LFM2.5 8B
  A1B) from the evaluation track: presets (config/models.ini.in), manifest
  rows (packages/models-coding-candidates.tsv, now 49.8 GB), router allowlist
  (libexec/pi-router.py), Pi model store/enabledModels (libexec/pi-sandbox),
  doctor counts (setup.sh) and tests. Mellum, LFM2.5 24B, Ornith and
  KAT-Coder remain; production models and profiles untouched.

## 2026.11-candidates - Coding candidate track for the six-model Pi comparison

- packages/models-coding-candidates.tsv: six pinned coding candidates (K2 Horizon
  7B, Mellum 2.1 12B A2.5B Thinking, LFM2.5 8B A1B, LFM2.5 24B A2B, Ornith 1.5
  9B, KAT-Coder V2.5 Dev 35B A3B), Q4_K_M, revisions/sizes/SHA-256 pinned from
  the HF API (2026-11-21), 60.5 GB total; production models and profiles intact.
- setup.sh install --coding-candidates: idempotent fetch (reuse, resume,
  SHA-256, headroom check), preset sync with backup, router preset reload;
  doctor reports candidate files + preset registration.
- uninstall.sh --remove-candidates: removes only the candidate GGUFs.
- config/models.ini.in: six candidate presets, native 262144 context per
  evaluation brief, Q4_0 KV, per-model samplers, cpu-moe for the MoE models.
- libexec/pi-router.py: model allowlist with per-id context/output limits;
  catalog filter and output caps follow the selected model.
- libexec/pi-sandbox: seven-entry offline model store (production + six
  candidates), enabledModels covers all ids, `pi --model candidate-…` and
  /model selection, coding-long-256k default unchanged.
- tests/pi-router.py: candidate limit and allowlist regressions (8/8).
- new docs: CODING_CANDIDATES.md (install, presets, Pi, MXFP4 gate, rollback).
- smoke A-F 2026-11-21, all six PASS incl. tool-call emit/roundtrip, reasoning
  separation, context recall, model switching without OOM; warm decode/prefill
  t/s and VRAM: k2 13.7/38.7 6510MiB, mellum 26.7/42.5 4854, lfm8 52.1/72.6
  4434, lfm24 30.0/46.9 5196, ornith 13.3/24.5 6430, kat 28.7/45.8 6392
  (auto-fit placement, 262144 preset, KV on host; tests/pi-sandbox.ts allowlist
  now covers the seven coding models, 11/11 probe flags true).

## 2026.11-permissions - Pi autonomy: Build as the standard mode

- config/permission-mode.json.in: pi-permission-modes profile rendered on
  install to ~/.pi/agent/permission-mode/permission-mode.json — defaultMode
  build; autonomous file/bash/tool/skill work inside the project, OS sandbox
  on, denyRead masks ssh/gnupg/aws/netrc/browser/cloud/pi-auth, skills
  read-only, network allowlist (npm/PyPI/GitHub/crates/localhost), push and
  destructive git stay ask, plan approval switches to build.
- libexec/pi-sandbox: mount ~/.pi-lens writable (pi-lens state); bwrap
  nesting verified on Fedora (allowNestedUserNamespaces in the mode profile).
- setup.sh renders the profile on install (existing kept), doctor checks
  defaultMode==build; unit tests 10/10, --dry-run clean.
- policy matrix 24/24 deterministic (allow/ask/deny per surface incl. bash
  AST rules); headless inference roundtrip through router verified.

## 2026.11-pi-ext - Pi extensions, templates, context record

- manifest config/pi-manifest.json: pi-lens 4.5.1, pi-permission-modes 2.7.2,
  pi-workspace-history 0.5.2, pi-todo-agent 0.3.0 (pinned, doctor-checked);
  pi-condense experimental-off, pi-sessions excluded (node>=24 vs pinned 22).
- setup.sh installs manifest-pinned extensions + config/prompts templates
  (finish/review/fix-ci/finish-docs); backup/uninstall cover prompts+npm.
- doctor reports extensions, templates, LSPs; unit tests 10/10.
- new docs: PI_EXTENSIONS.md, PI_COMMANDS.md, CONTEXT_ENGINEERING.md;
  measured A/B: native 49s/9826 vs +ext 50s/16951 ctx, both correct.


## 2026.11 - Pi one-click stack

- setup.sh becomes a command interface: install/update/repair/doctor/status/
  test/benchmark/backup/restore/uninstall plus --dry-run; resumable,
  idempotent, lock-protected, managed-file drift aborts.
- Pi Coding Agent 1.5.2 joins the stack: pinned npm prefix install, native
  llama.cpp provider to the router, coding-long-256k default (262,144/8,192),
  compaction 39322/20000, shared skills natively, MCP via mcp.json, sessions
  under ~/.pi/agent.
- bwrap project sandbox `pi-sandbox` ships as a managed tool.
- claude-local/codex-local wrappers and their API-compat shims removed;
  cloud Claude Code and Codex untouched. Recovery bundle documented.
- models.tsv extended: license, role, quant, context, tools, profile,
  display name; revisions and SHA-256 still pinned, downloads stay manual.
- hardware detection reports distro/arch/CPU/RAM/VRAM/glibc/THP and warns
  outside the tested envelope instead of guessing.
- English docs for architecture, models, Pi, MCP, skills, performance,
  benchmarks, security, backup, troubleshooting; German measurement record
  preserved; README rewritten.
- CI: shell syntax, shellcheck, JSON/manifest/doc-link gates and platform
  independent unit tests; CUDA/Fedora lanes documented as local-only.

## 2026.11-restore - b12503 restore kit

- llama.cpp b12503 CUDA, seven router profiles over three GGUFs, WebUI MCP
  registry, writing templates, units, benchmarks. Initial state.
