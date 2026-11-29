# Modellwahl und Modellvergleich im Creative Studio

Stand 2026-11-29. Fünf Gemma-4-26B-A4B-Modelle sind im Studio wählbar und lassen sich mit demselben englischen Schreibauftrag vergleichen.
Alles läuft über den vorhandenen nativen llama.cpp-Router (b12628, CUDA) auf `127.0.0.1:8080`. Es gibt keine zweite Inferenz-Engine, kein Ollama
und keinen Fork. Die Gewichte liegen gleichzeitig auf der SSD; im RAM und VRAM ist immer genau ein Modell aktiv (`--models-max 1`).

## 1. Die fünf Modelle

Quelle der Fakten: `libexec/creative_studio_models.py` (`REGISTER`), `GET /api/models` und `packages/models*.tsv`. Lizenzstatus und Uncensored-Status
sind getrennte Felder. Kein Modell gilt wegen seines Namens oder Tags als uncensored oder kommerziell freigegeben, und keines wurde lokal auf
Ablehnungsverhalten geprüft (`locally_verified: false`).

| Anzeigename | Router-Alias | Datei | Größe (Byte) | Revision | Herkunft |
|---|---|---|---:|---|---|
| HauhauCS – Research & Planning | `research-code` | `Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-Q4_K_M.gguf` | 16.796.015.520 | `f9093662` | `HauhauCS/Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-MTP` |
| Gemory – Creative Writing | `story` | `Gemory-26B-A4B-Q4_K_M.gguf` | 16.796.016.096 | `a8bb79d6` | `UltimateIntent/Gemory-26B-A4B-GGUF` |
| Vain – Character & Dialogue | `vain` | `Gemma-4-Vain-26B-A4B-Q4_K_M.gguf` | 16.796.015.424 | `4983daf2` | `Ozili/Gemma-4-Vain-26B-A4B-GGUF` |
| Vesper – Dark Fiction | `vesper` | `Vesper-26B-A4B-Nocturne.Q4_K_M.gguf` | 16.796.018.336 | `78c581be` | `mradermacher/Vesper-26B-A4B-Nocturne-GGUF` |
| Orion – Interactive Narrative | `orion` | `TheDrummer_Orion-26B-A4B-v1.1-Q4_K_M.gguf` | 17.966.167.008 | `ecc1d958` | `bartowski/TheDrummer_Orion-26B-A4B-v1.1-GGUF` (Original: `TheDrummer/Orion-26B-A4B-v1.1`) |

HauhauCS und Gemory waren schon installiert und wurden nicht erneut geladen. Vain, Vesper und Orion sind neu (zusammen 51,6 GB). Die vollständigen
SHA-256-Werte stehen in `packages/models.tsv` (HauhauCS, Gemory) und `packages/models-writing-candidates.tsv` (Vain, Vesper, Orion) und werden von
`./setup.sh install --writing-candidates` gegen die lokalen Dateien geprüft. Jede Datei wurde nach dem Download mit dem von Hugging Face veröffentlichten
LFS-Hash und der Größe verglichen.

### Lizenz- und Uncensored-Status (getrennt gespeichert)

| Modell | Lizenz laut Repository | Basis | Kommerzielle Freigabe | Uncensored-Status |
|---|---|---|---|---|
| HauhauCS | `gemma` (Repository-Tag), Basis Apache-2.0, **Widerspruch ungeklärt** | `google/gemma-4-26B-A4B-it` | nicht freigegeben | vom Herausgeber als uncensored bezeichnet, nicht selbst geprüft |
| Gemory | `apache-2.0` | `google/gemma-4-26B-A4B-it` | nicht freigegeben (Apache-2.0 deklariert, nicht rechtlich geprüft) | vom Herausgeber als uncensored bezeichnet, nicht selbst geprüft |
| Vain | `apache-2.0`; Basis `trohrbaugh/gemma-4-26B-A4B-it-heretic-ara-v2` ebenfalls `apache-2.0` | LoRA auf `google/gemma-4-26B-A4B`, eingemischt in die Heretic-Basis | nicht freigegeben (Trainingstexte nicht dokumentiert) | vom Herausgeber als uncensored bezeichnet (Heretic-Basis), nicht selbst geprüft |
| Vesper | `apache-2.0`; Basis `google/gemma-4-26B-A4B-it` | Feinabstimmung `ReadyArt/Vesper-26B-A4B-Nocturne` | nicht freigegeben | **nicht als uncensored bestätigt**: Der Herausgeber behält laut Auftrag die Ablehnungsmechanismen, die Modellkarte behauptet kein uncensored. Das Modell kann ablehnen. |
| Orion | **keine Lizenzangabe** in beiden Repositories (weder Tag noch Datei) | `google/gemma-4-26B-A4B-it` (Apache-2.0) | **gesperrt**, bis der Autor eine Lizenz nennt | von Dritten als uncensored beschrieben, nicht bestätigt |

Interne Tests sind für alle fünf in Ordnung. Veröffentlichung und Weitergabe von Texten oder Gewichten bleibt für alle ohne ausdrückliche Prüfung
ausgeschlossen. Orion darf nicht weitergegeben werden.

## 2. Bedienung

### Modell im Chat wählen

Im Eingabebereich steht neben „Tätigkeit“ die Auswahl **Modell**. „Modell: automatisch“ ist die Vorgabe und lässt die Rollenmodelle des Studios arbeiten
(Schreiben, Prüfen, Planen wie bisher). Wählst du eines der fünf, antwortet dieser Chat mit diesem Modell; die Wahl ist der Standard des Chats, wird
im Chat gespeichert (`sessions.writer_model`) und gilt nach dem Neuladen weiter. Nicht verfügbare Modelle (Datei fehlt oder Router kennt sie nicht)
bleiben sichtbar und sind gesperrt.

* Freie Chat-Antworten und das geführte Schreiben im Chat laufen mit dem gewählten Modell, mit dessen eigenem Chat-Template. Für die Modelle der Liste
  wird kein Human-Writing-Tag eingefügt.
* Die Story-, Artikel- und Spielproduktion (Planen, Schreiben, Überarbeiten) bevorzugt das gewählte Modell. Prüfschritte (Sprachprüfung, Story-Audit,
  Bildprompts) behalten ihre konfigurierten Rollenmodelle.
* Ein Wechsel ändert keine Nachricht, kein Dokument und keinen Ordner. Bisherige Antworten bleiben, wie sie sind.
* Läuft ein Vergleich, lehnt der Chat neue Nachrichten mit einer Erklärung ab (HTTP 409 `comparison_running`), statt das Modell unter dem Vergleich zu wechseln.

### Modelle vergleichen

Im Chat schreiben, zum Beispiel:

* „Compare all five models using this story prompt: *<Auftrag>*“
* „Run this game narrative brief with Gemory, Vain and Orion: *<Auftrag>*“
* „Vergleiche alle fünf Modelle mit Test A, blind“
* „Compare Vain and Orion“ → das Studio fragt nach dem Auftrag; die nächste Nachricht ist der Auftrag, oder „Test C“ nennt einen der festen Tests.

Das Studio speichert den Auftrag unverändert, legt eine Karte „Modellvergleich“ in den Chat und startet die Modelle nacheinander. „blind“ oder „anonym“ im
Satz schaltet den Blindmodus ein. Die Karte zeigt, was gerade läuft, und bietet „Ergebnisse ansehen“, „Vergleich abbrechen“ und „Fehlgeschlagene wiederholen“.

**Ablauf je Modell:** Wartet auf freie GPU (kein Bildauftrag, kein anderes Modell mitten in einer Antwort) → andere Modelle entladen → prüfen, dass Speicher
frei wurde → Modell laden und bereit melden → Serverkontext prüfen (genau 262.144 Tokens, sonst Fehler `context_mismatch`, nie ein kleineres Fenster) →
Text erzeugen (gestreamt) → Messwerte und automatische Kennzahlen speichern.

Alle Modelle erhalten denselben Auftrag, denselben Systemtext, denselben Ordnerwissen-Kontext (einmal gebildet und mit Prüfsumme gespeichert) und
dieselben Sampling-Werte (Temperatur 0,7, top-p 0,95, top-k 64, min-p 0,05, Wiederholungsstrafe 1,0, Seed 20261129, höchstens 8192 Ausgabe-Tokens).
Das Chat-Template ist je Modell das eigene aus der GGUF-Datei; das Denken ist abgeschaltet (`enable_thinking: false`). Die Presets (`vain`,
`vesper`, `orion`, `research-code`, `story`) tragen keine Schreibvorlage.

### Ansicht, Blindmodus, Bewertung

„Ergebnisse ansehen“ öffnet den Vergleich: Auftrag und Einstellungen, Tabelle der Messwerte, ein Umschalter zwischen den Texten, der **Originaltext
unverändert**, die technischen Angaben je Modell (Modell, Datei, Revision, Lizenzstatus, kommerzielle Freigabe, Uncensored-Status, Kontext,
Prompt- und Ausgabe-Tokens, Tokens/s, Prompt-Verarbeitung, Ladezeit, Spitzen für RAM und VRAM) und die Bewertung.

* **Blind:** Die Texte heißen A bis E in zufälliger, gespeicherter Reihenfolge. Namen, Messwerte, Lizenz- und Uncensored-Angaben bleiben verborgen,
  bis „Namen aufdecken“ gedrückt wird. Das geht erst, wenn der Vergleich beendet ist.
* **Bewertung:** Du gibst je Kriterium 1 bis 5. Story-Tests (A, C, D, E): natürliches Englisch, Erzählqualität, Handlungsaufbau, Figurenentwicklung,
  glaubwürdige Dialoge, Tempo, emotionale Wirkung, Kontinuität, Stimmigkeit der Welt, Auftragstreue, keine KI-Klischees. Spieltest (B): Lore,
  Figurenbögen, Quest-Design, verzweigte Handlung, bedeutsame Entscheidungen, Folgen, NPC-Dialoge, Cutscenes, Weltregeln, Handlungskontinuität,
  Auftragstreue.
* **Automatische Messung** (`source = auto`) liegt getrennt von deiner Bewertung (`source = human`): Wörter (und Abweichung vom Ziel), gleiche
  Satzanfänge, wiederholte Vier-Wort-Folgen, Dialogzeilen, Absätze, Satzlänge und der Linter des Human-Writing-Skills. Sie beschreibt den Text und
  bewertet seine Qualität nicht. Der Linter erkennt Muster, keine Autorschaft.
* **Human-Writing:** „Human-Writing-Audit“ (Linter-Befund) und „Überarbeitete Fassung erzeugen“ (Human-Writing-Profil) legen ihr Ergebnis als Variante
  neben das Original. Der Originaltext jedes Modells wird nie verändert.

### Wo die Ergebnisse liegen

In der Studio-Datenbank `~/.local/share/creative-studio/studio.sqlite3` (Schema 10), Tabellen `comparisons`, `comparison_runs`, `comparison_scores`,
`comparison_variants`. Sie überleben Neustarts; ein Lauf, der beim Neustart lief, beginnt von vorn und ein halber Text wird nie als Ergebnis behalten.
Abrufbar über die Karte im Chat, `GET /api/comparisons[?session_id=]` und `GET /api/comparisons/<id>`. Die Läufe der Abnahme sind zusätzlich als JSON unter
`docs/results/model-comparison/` abgelegt.

## 3. Feste Testaufträge (englisch, versioniert)

In `libexec/creative_studio_models.py` (`TESTS`, Version `2026-11-29`). Jeder Vergleich speichert den Wortlaut und seine SHA-256 unverändert.

| Test | Inhalt |
|---|---|
| A | Kurzgeschichte, rund 1.500 Wörter, charaktergetrieben, glaubwürdige Dialoge, abgeschlossener Spannungsbogen |
| B | Vollständige Geschichte eines fiktiven Fantasy-Adventure-Spiels: Premise, Worldbuilding mit Weltregeln, Hauptfiguren, zentraler Konflikt, Drei-Akt-Struktur, Quests, Spielerentscheidungen, mehrere Enden |
| C | Szene mit drei deutlich unterschiedlichen Figuren, deren Ziele kollidieren (Schmuggler, Inspektorin, Tochter), rund 900 Wörter |
| D | Dunkle Fantasy, moralisch komplexe Figuren, nicht umkehrbare Folgen, atmosphärisch, rund 1.500 Wörter |
| E | Einen künstlich klingenden englischen Artikel in natürliches Englisch überarbeiten (Text im Auftrag, wird unverändert gespeichert) |

Kurze Schreibaufträge beweisen keine Langkontextqualität. Der 256K-Nachweis läuft getrennt (Abschnitt 5).

## 4. Konfiguration

Alle fünf Presets in `config/models.ini.in` (installiert nach `~/.config/llama.cpp/models.ini`):

```ini
ctx-size = 262144      n-predict = 8192      parallel = 1 (global)   fit = off (kein stilles Verkleinern)
flash-attn = on        cache-type-k/v = q8_0  batch-size = 2048       ubatch-size = 64      cpu-moe = true
```

`cpu-moe` legt die MoE-Experten in den Arbeitsspeicher, die Aufmerksamkeitsschichten und der q8_0-KV-Cache bleiben auf der GPU. Dieses Profil wurde am
24./25.11. für diese Modellgeometrie gemessen (siehe `docs/GEMMA4-256K-MIGRATION-REPORT.md`); die drei neuen Modelle haben dieselbe Geometrie und dieselbe
Dateigröße (Orion 1,2 GB mehr). Die Messung der neuen Modelle steht in Abschnitt 5.

**Auto-Compaction bei 85 %:** Der Chat-Weg zählt die Tokens über den Router. Ab 0,85 × 262.144 werden ältere Nachrichten verdichtet; **Systemnachrichten
(Ordnerwissen, Kanon, Story-Bibeln, Figurendaten) bleiben wörtlich erhalten**, die zwölf neuesten Nachrichten ebenfalls. Die Zusammenfassung schreibt das
Modell des Chats (kein zweites Modell wird geladen) und nennt Namen, Figuren, Weltregeln, Entscheidungen und Quellen genau. Die Datenbank bleibt
unverändert; die Verdichtung betrifft nur die Anfrage an das Modell und ist im Stream gekennzeichnet.

## 5. Messungen und Nachweise

Echter Lauf am 29.11.2026 über das Live-Studio und den echten Router (Tests A bis E, je alle fünf Modelle, 25 Texte, alle fertig, kein Ausfall). Rohdaten:
`docs/results/model-comparison/` (`test-<A–E>.json` mit Auftrag, Originaltexten, Messwerten, Modell- und Lizenzangaben, automatischen Kennzahlen; `register.json`).

### Laden, Entladen, Speicher, Geschwindigkeit

Messung jeweils während der Läufe (Abtastung alle 0,5 s, die Spitzen sind Maxima der Stichproben). Der Router lädt aus dem Seitencache; die Ladezeiten gelten für
Modelle, die kurz zuvor schon im RAM lagen, ein kalter Start von der SSD wurde nicht gemessen.

| Modell | Tokens/s (Erzeugung) | Prompt-Verarbeitung | Laden | VRAM-Spitze llama-server | RAM-Spitze (RSS) | Beim Entladen frei |
|---|---|---|---|---|---|---|
| HauhauCS | 26,9 bis 30,6 | rund 37 Tokens/s | 12 bis 15 s | 5,9 GB | 15,8 bis 16,3 GB | 6,6 GB |
| Gemory | 26,2 bis 30,5 | rund 38 Tokens/s | 9 bis 14 s | 5,9 GB | 16,0 bis 16,3 GB | 5,9 GB |
| Vain | 27,4 bis 30,4 | rund 39 Tokens/s | 10 bis 18 s | 5,9 GB | 15,4 bis 16,0 GB | 5,9 GB |
| Vesper | 28,1 bis 30,8 | rund 40 Tokens/s | 9 bis 15 s | 5,9 GB | 15,7 bis 16,6 GB | 5,9 GB |
| Orion | 25,3 bis 28,7 | rund 33 Tokens/s | 9 bis 14 s | 6,6 GB | 16,5 bis 17,1 GB | 5,9 GB |

* Die GPU insgesamt (inklusive Oberfläche, rund 0,35 GB) erreichte höchstens 7,0 GB von 8,15 GB, also bleibt eine Reserve von etwa 1,1 GB. Orion ist die größte Datei und belegt
  0,8 GB mehr VRAM als die anderen; mit dem gleichen Profil bleibt die Reserve eingehalten.
* Das System insgesamt brauchte bis zu 26 GB RAM. Beim Wechsel gab das Entladen den GPU-Speicher jeweils frei (Differenz oben), bevor das nächste Modell geladen wurde; zu keinem
  Zeitpunkt waren zwei große Modelle geladen (Test mit Fake-Router: `max_loaded == 1`).
* **Optimierung:** Das Profil (`cpu-moe`, `ubatch-size 64`, `batch-size 2048`, Flash-Attention, KV q8_0, 262.144 Kontext, `fit off`) stammt aus den Messungen vom 24./25.11. für diese
  Modellgeometrie und wurde unverändert übernommen. Neue Messreihen zu `n-cpu-moe`, Batch- und Thread-Werten wurden **nicht** gefahren; ohne Messung wurde nichts geändert.
  Mehr Experten auf die GPU zu legen würde die Reserve von rund 1,1 GB aufbrauchen, besonders bei Orion.

### 256K-Nachweise

`tests/gemma4-256k-check.py` (etwa 245.000 Prompt-Tokens mit vier Schlüsseln bei rund 10K, 100K, 200K und 240K, danach eine lange Ausgabe von bis zu 8.192 Tokens).

| Modell | Ergebnis | Hinweis |
|---|---|---|
| HauhauCS | nicht bestanden (25.11.) | 229.547 Tokens verarbeitet, späte Schlüssel falsch oder leer. Freigegeben bis 100K. |
| Gemory | nicht bestanden (25.11.) | 244.823 Tokens verarbeitet, Schlüssel bei 200K und 240K falsch. Freigegeben bis 100K. |
| Vain | **bestanden** (29.11.) | 244.823 Tokens verarbeitet in 47 Minuten, alle vier Schlüssel richtig, Ausgabe 37,4 Tokens/s. Die Antwort begann mit Denkschritten; das Skript fand die Schlüssel trotzdem. Einmal gelaufen, nicht wiederholt. |
| Vesper | **nicht geprüft** | Lauf nach 18 Minuten abgebrochen. |
| Orion | **nicht geprüft** | Nicht gestartet. |

Nach dem Lauf zeigt jedes Modell in „Modelle“ den Stand. Das Fenster ist bei allen fünf auf 262.144 Tokens eingestellt und vom Server bestätigt; ob ein Modell dieses Fenster auch inhaltlich nutzt, zeigt nur der Test.
Die Ursache der späten Fehler bei HauhauCS und Gemory ist die Modellgeometrie (hybride Aufmerksamkeit), nicht die Einstellung (`docs/GEMMA4-256K-MIGRATION-REPORT.md`).

### Automatische Messungen der Texte (nur beschreibend)

Die Linter-Kennzahl des Human-Writing-Skills und die Wortzahlen stehen je Text in den JSON-Dateien. Bewertet hat sie noch niemand: Es gibt **keine** menschlichen Bewertungen zu diesen Läufen, und die
Qualität der Texte ist damit nicht beurteilt. Auffällig bei den Wortzahlen: Test C (Ziel rund 900) bei Gemory 3.287 Wörter, Test B bei Orion 2.600 Wörter, Test A bei Vesper nur 779 und bei Vain 2.095 Wörter (Ziel 1.500).

## Verbleibende Probleme

* 256K-Nachweis für Vesper und Orion steht aus (je etwa 50 Minuten).
* Kein kalter Ladetest von der SSD, keine neuen Optimierungsmessreihen.
* Der Vergleich belegt die GPU: Bildaufträge warten, solange er läuft, und der Chat lehnt Nachrichten ab. Ein Bildauftrag mit langer Wartezeit kann in dieser Zeit auf `gpu_wait_timeout` laufen.
* Laufende Vergleiche erscheinen nicht in der Aufgabenleiste (universelle Aufgabenansicht), nur als Karte im Chat.
* Die Bewertung der Texte (menschlich) fehlt noch; Vesper kann ablehnen (Uncensored-Status nicht bestätigt), in den Tests hat es keine Ablehnung gegeben.

## 6. Technik

| Route | Zweck |
|---|---|
| `GET /api/models` | Register mit Datei- und Routerstatus, Kontextprofil, Sampling |
| `POST /api/models/<id>/verify` | SHA-256 der lokalen Datei berechnen und gegen die Veröffentlichung prüfen |
| `POST /api/sessions/<id>/model` | Modell des Chats setzen (`{"model_id": null}` = automatisch) |
| `GET /api/comparison-tests` | die festen Testaufträge |
| `POST /api/comparisons` | Vergleich starten (`models`, `prompt` oder `test_id`, `session_id`, `blind`) |
| `GET /api/comparisons[?session_id=]`, `GET /api/comparisons/<id>` | Ergebnisse (im Blindmodus bis zum Aufdecken ohne Namen und Messwerte) |
| `POST /api/comparisons/<id>/{cancel,retry,reveal}` | steuern |
| `POST /api/comparisons/<id>/runs/<run>/{ratings,audit,revision}` | Bewertung, Audit, überarbeitete Fassung |

Module: `libexec/creative_studio_models.py` (Register, Tests, Speicherung, Worker, Messung), Hauptskript (Routen, Chat-Erkennung, Compaction), Web:
`lib/models.ts`, `lib/models-ui.ts`, `styles/models.css`. Tests: `tests/creative-studio-models.py` (Fake-Router, 31 Prüfungen),
`tests/creative-studio-models.mjs` (Firefox, 12 Prüfungen mit axe), `tests/creative-studio-models-real.py` (echte Läufe).
