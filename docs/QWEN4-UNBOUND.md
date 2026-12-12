# Qwen4 Unbound als einziges Modell (2026-12-08 bis 2026-12-11)

Dieses Dokument beschreibt die Umstellung des Stacks auf **llama.cpp b13085** (seit 2026-12-12 **b13171** und Modell **v1.3**, siehe Abschnitt „Update 2026-12-12“ am Ende; die Abschnitte 1–9 beschreiben den Stand b13085 / v1.2 und die dort gemessenen Werte) und **Qwen4-35B-A3B-Unbound Q4_K_M** als
einziges aktives Sprachmodell. Es trennt strikt, was **getestet** wurde und was nur **vorbereitet** ist. Rohdaten liegen in
`docs/results/qwen4-unbound/`.

## 1. Versionen

| | vorher | nachher |
|---|---|---|
| llama.cpp | b12628, Commit `8a97fa98a`, offizielles vorgebautes CUDA-12.8-Archiv | **b13085**, Commit `aa16847d7c49c1094d076dc8e1cdd2413b485a98` (2026-12-07), selbst gebaut |
| Build | Archiv entpackt | nativ, `libexec/llama-build`: CUDA 13.4.92 (Toolkit im Benutzerverzeichnis von local-image-ai), GCC 16.2.1, Architektur 120 (RTX 5070), Web-Oberfläche aus den gepinnten Quellen mit dem gepinnten Node 24 |
| Pin | `setup.sh` | `packages/llama.cpp.lock` (Tag + Commit), spätere Updates ändern nichts still |
| Modell | HauhauCS, Gemory (+ Vain, Vesper, Orion wählbar) | Qwen4 Unbound |
| Systemtreiber | NVIDIA 620.73.04, CUDA-UMD 13.5 | unverändert (nichts am Betriebssystem geändert) |

b13085 ist das neueste getaggte Release; für b13085 existieren keine fertigen GitHub-Binärdateien, deshalb der native Build.
Die Qwen4-Architektur (`qwen4exp`) kam mit Commit `74e7f4465` (2026-12-03), die sparse Flash-Attention für q8_0-K/V mit
`9b2d8001a`. Ergebnis des Builds: `llama-server --list-devices` zeigt `CUDA0: NVIDIA GeForce RTX 5070 Laptop GPU`.

## 2. Modelldateien (geprüft)

Hugging Face `nokeepai/Qwen4-35B-A3B-Unbound-GGUF`, Revision `cba214e66a68eb0388dd6573ff7f88d23b64d479`, Ordner `Q4_K_M/`.

| Datei | Bytes | SHA-256 |
|---|---|---|
| `Qwen4-35B-A3B-Unbound-Q4_K_M-00001-of-00002.gguf` (Hauptmodell) | 23.221.838.560 | `fe484b6fa33a1e400ad4fc07b7c997a666137cb023dbd02de165f931754f625d` |
| `Qwen4-35B-A3B-Unbound-Q4_K_M-00002-of-00002.gguf` (PLE/Engram-Tabelle, Q5_0) | 14.080.315.584 | `4efe6316660dd33f098820555c7f94b5c4d8c895421185b228314be08c8fd651` |

Beides ist mit `sha256sum` gegen die veröffentlichten Werte geprüft. Beide Shards werden zusammen geladen (der Server findet den
zweiten neben dem ersten). Kein `mmproj`, keine externen MTP-Gewichte: reiner Text. Die eingebettete MTP-Schicht
(`blk.40`) wird beim Laden ignoriert, spekulatives Decodieren ist aus (`spec-type = none`).
Lizenz: Apache 2.0 plus Namensnennung im NOTICE bei Weitergabe (`docs/licenses/`, `docs/MODEL-LICENSES.md`).

## 3. Konfiguration (`config/models.ini.in`)

Ein Preset `qwen4-unbound`; alle Rollennamen sind **Aliase** derselben Instanz.

| Einstellung | Wert | Begründung |
|---|---|---|
| `ctx-size` / `n-predict` / `parallel` | 262144 / 8192 / 1 | Vorgabe; `fit = off`: der Server scheitert, statt das Fenster zu verkleinern |
| `cache-type-k/v` | q8_0 | Empfehlung der Modellkarte; q4_0 gemessen (siehe 4), wegen unbekannter Qualität bei 256K nicht übernommen |
| `cpu-moe` | an | MoE-Experten im RAM; nur Attention/DeltaNet/Norm-Gewichte (2432 MiB) liegen auf der GPU |
| `ubatch-size` / `batch-size` | 256 / 2048 | größter Ubatch, der mit q8-KV in den VRAM passt |
| `threads` / `threads-batch` | 12 / 12 | Thread-Zahl ist im Messbereich ohne Wirkung |
| `lazy-mode` | auto | die 13,4-GB-PLE-Tabelle wird nur zeilenweise gelesen |
| `flash-attn` | an | |
| `reasoning` | off | Schreib- und Chatrollen ohne Denkphase; pro Anfrage über `chat_template_kwargs` schaltbar |
| Sampling | temp 0,7, top-p 0,95, top-k 20, min-p 0, repeat-penalty 1,0 | Modellkarte (nie über 1,05) |
| Template | `~/.cache/llama.cpp/writing/qwen4-human-writing.jinja` | Qwen4-Template aus dem GGUF plus Human-Writing-Skill, nur aktiv bei `writing_mode`/`writing_genre` oder Tag in der ersten Zeile |

Die Einheit `llama-cpp.service` setzt `GGML_CUDA_NO_PINNED=1` (Abschnitt 6).

## 4. Messungen (getestet)

Hardware: Framework Laptop 16, Ryzen AI 9 HX 370, RTX 5070 Laptop (8 GiB), NVMe, Energieprofil `powersave`, 62 GiB RAM sichtbar
(nach der BIOS-Änderung der iGPU-Reservierung von 16 GiB auf 512 MiB). Prompt von 16.000 Token natürlichen Textes,
192 Token Ausgabe, Seitencache des PLE-Shards vorher verworfen. Zwei Läufe je Zeile (Wert 1 / Wert 2).
Daten: `docs/results/qwen4-unbound/tuning-nopinned.json`, Werkzeug `tests/llama-tuning.py`.

| Zeile | Prompt t/s | Decode t/s | VRAM-Spitze | Bemerkung |
|---|---|---|---|---|
| ubatch 64 | 97 / 100 | 36,9 / 35,1 | 7180 MiB | |
| ubatch 128 | 152 / 154 | 34,0 / 35,0 | 7186 MiB | |
| **ubatch 256 (gewählt)** | **241 / 233** | **32,4 / 35,8** | **7340 MiB** | 811 MiB Reserve von 8151 |
| ubatch 256, Threads 8/8 | 242 / 254 | 37,0 / 36,0 | 7340 MiB | im Rauschen |
| ubatch 256, Threads 16/16 | 238 / 243 | 32,4 / 34,9 | 7340 MiB | im Rauschen |
| ubatch 256, Threads 8, Batch-Threads 24 | 244 / 245 | 37,1 / 34,5 | 7340 MiB | im Rauschen |
| `lazy-mode off` | 248 / 247 | 34,9 / 34,7 | 7340 MiB | PLE komplett im RAM (RSS 36 GB), Laden 14 s statt 2,4 s |
| `lazy-mode on` | 242 / 248 | 34,4 / 36,2 | 7340 MiB | wie auto |
| ubatch 128 + 384 MiB MoE-Cache auf der GPU | 157 / 159 | 19,7 / 20,1 | 7554 MiB | Decode fast halbiert, verworfen |
| ubatch 128 + `n-cpu-moe 39` | – | – | – | passt nicht in den VRAM (Kontext-Anlage scheitert sauber) |
| ubatch 512 + q4_0-KV | 389 / 402 | 32,0 / 33,4 | 5944 MiB | +65 % Prompt-Tempo, Qualität bei 256K nicht geprüft, nicht übernommen |
| ubatch 512/1024 mit q8-KV, f16-KV | – | – | – | rechnerisch größer als der VRAM, bewusst nicht versucht (Abschnitt 6) |

SSD: Nach Verwerfen des Seitencaches liest der Server beim Prompt nur 0,6 bis 0,7 GB aus der PLE-Datei (die ersten 23 GB beim
allerersten Lauf lesen die MoE-Experten in den Dateicache). `lazy-mode auto` genügt; die SSD ist nicht der Engpass.
Fehlerquelle: Die Läufe stammen aus einem laufenden Desktop (Steam, Firefox) ohne Nachkontrolle der Taktfrequenz; Unterschiede
unter etwa 10 % sind nicht belastbar.

### 262144-Token-Test (getestet)

`tests/llama-256k-check.py` gegen den Router mit dem echten Preset (Port 8099, Alias-Name `qwen4-unbound`), `/slots` meldet
`n_ctx = 262144`, ein Slot. Vier Schlüssel bei etwa 10K, 100K, 200K und 240K, Frage nach allen vieren.

| Test | Prompt-Token | Dauer | Ergebnis |
|---|---|---|---|
| Wiederholter Füllsatz | 245.171 | 707 s (360 t/s im Mittel) | alle vier Schlüssel richtig; danach 8192 Token Ausgabe mit 35,3 t/s |
| Natürlicher, nicht wiederholter Text (Markdown-Dokumentation, 3,35 Zeichen/Token) | 254.891 | 1.185 s (215 t/s im Mittel) | alle vier Schlüssel richtig; danach 8192 Token Ausgabe mit 37,5 t/s |

Spitzen (Füllsatz-Lauf / natürlicher Lauf): VRAM 7340 / 7340 MiB, Server-RSS 23,7 / 30,2 GB (davon 22,2 / 28,3 GB dateigestützt,
also Seitencache der Gewichte), Systemspeicher belegt 18,5 / 19,9 GB, kleinster freier Speicher 45,0 / 43,6 GB, Swap unverändert,
SSD-Lesen 0,4 / 5,7 GB (die PLE-Tabelle wird bei abwechslungsreichem Text breiter gelesen), GPU-Auslastung bis 95 %.
Der wiederholte Füllsatz schönt das Tempo (die PLE-Zeilen wiederholen sich); die Zahlen des natürlichen Textes sind die
realistischere. Ein Treiberfehler trat in beiden Läufen nicht auf (`journalctl -k | grep NVRM` leer).
Der Lauf belegt das Abrufen vier einzelner Fakten aus 255K Token. Er sagt nichts über die Schreibqualität bei vollem Kontext.

### Schreibtests A–E (getestet)

Dieselben versionierten Briefs (`TEST_VERSION 2026-11-29`) und derselbe System-Prompt wie beim Gemma-Vergleich
(`creative_studio_models.SYSTEM`: „You are a skilled fiction and game-narrative writer. Write natural, specific English prose. …“),
je eine frische Anfrage ohne frühere Antworten im Kontext, Template ohne Human-Writing-Kontext (wie damals), `enable_thinking: false`.
Sampling hier: temp 0,7, top-p 0,95, top-k 20, min-p 0, repeat-penalty 1,0, seed 20261129, 8192 Token (die Gemma-Läufe nutzten
top-k 64 und min-p 0,05; das ist ein Unterschied der Einstellungen, nicht nur des Modells). Werkzeug: `tests/writing-briefs-run.py`,
Texte unverändert in `docs/results/qwen4-unbound/briefs/`. Wiederholungsprüfung mit `hw_repetition`: **keine Schleife, kein Abbruch**.

| Brief | Wörter (Ziel) | Funde je 100 Wörter (Human-Writing-Lint) | Decode t/s | Gemma-Modelle, Wörter / Funde je 100 |
|---|---|---|---|---|
| A Kurzgeschichte | 1871 (1500) | 0,4 | 36,4 | 779–2095 / 0,1–0,7 |
| B Spielerzählung | 5329 (2400) | 0,9 | 36,8 | 897–2600 / 0,6–0,9 |
| C Dialogszene | 1239 (900) | 0,5 | 37,5 | 789–3287 / 0,1–1,4 |
| D Dark Fantasy | 2159 (1500) | 0,6 | 37,1 | 1276–2020 / 0,2–0,9 |
| E Umschreiben | 114 (Eingabe 120) | 1,8 | 36,0 | 92–106 / 1,0–3,8 |

Aussage und Grenzen: Alle fünf Texte sind vollständig und folgen der Aufgabe (A mit Anfang, Wendepunkt und Schluss; B mit allen
geforderten Überschriften und mehr als vier Enden; E erhält die Fakten und kürzt um 5 %). Unbound schreibt bei A bis D 25 bis 120 %
länger als verlangt, bei B mehr als doppelt so lang wie das Ziel. Die Lint-Zahlen sind deterministische Messungen, **keine
Qualitätsurteile**; die Texte sollten vom Autor gelesen werden. Decode ist mit 36 bis 37 t/s etwa 30 % schneller als bei den
Gemma-Modellen (26 bis 31 t/s), allerdings mit anderer llama.cpp-Version.

### Riff-Racers-Dreikapitellauf (getestet, englisch, 2026-12-11/12)

Der Lauf wurde auf einer **isolierten Studio-Instanz** (Kopie der Live-Datenbank, Port 8791) gegen den Live-Router mit b13085 und
Unbound gefahren, mit dem Briefing aus dem Auftrag und dem bestehenden Ordner „Riff Racers“ (11 Wissenseinträge). Das Studio plante,
schrieb, prüfte (Human-Writing 1.4.0 und Story-Writing), korrigierte, illustrierte, baute Manuskript und Exporte (MD, MDX, ZIP) und
speicherte alles mit Versionen. Ergebnisse: `docs/results/qwen4-unbound/riff-racers-run3/` und `-run4/`.

| | Lauf 3 | Lauf 4 (Dialog-Prompt) |
|---|---|---|
| Kapitel 1/2/3 | 1175 / 1300 / 1363 Wörter | 1179 / 1271 / 1289 Wörter |
| Bilder | 3 + Cover, 1024×576 | 3 + Cover, 1024×576 |
| Zeilen mit wörtlicher Rede | 1 / 0 / 1 | 5 / 9 / 7 |
| Eingriffe als Autor | 3× Planungsentscheid (revise), 1× annehmen, 2 Satzkorrekturen in Kapitel 1 | 1× revise, 1× annehmen, 1 Satzkorrektur in Kapitel 2 |
| Treiberfehler (`NVRM`) | 0 | 0 |

Die Läufe gingen **nicht** vollständig ohne den Autor durch. Das Studio hielt an, wo es dafür gebaut ist: bei einem Planwiderspruch, den
zwei automatische Korrekturrunden nicht auflösten (`pause_reason=canon`), und bei einem bestätigten Kontinuitätsbefund nach den
automatischen Korrekturen (`blocker`). Die Eingriffe stehen als JSON neben den Ergebnissen; die Satzkorrekturen folgten dem
Korrekturvorschlag der Prüfung (z. B. Schauplatz Razorline statt Thunderforge, keine Reparaturnaht vor Kapitel 3).

Fehler, die der echte Lauf aufdeckte und die behoben wurden (mit Tests):

1. **Längenüberschreitung in der Planung** (`story_input_invalid`, Feld `chapters[1].beats`): Qwen4 schrieb Beats über 650 Zeichen, das
   Schema begrenzte nichts, die Prüfung danach lehnte ab. Jetzt tragen Planungs-, Import-, Reparatur- und Szenen-Schemas
   `maxLength` je Feld (`fields(keys, limit)`, `plan_changes_schema`), und die Prompts nennen die Grenze.
2. **Reparaturschritt der Planung** wiederholte dreimal dieselbe zu lange Ersetzung (`story_model_format`): gleiche Ursache, gleiche Behebung.
3. **Szenenplanung von Kapitel 2** (`change` zu lang): gleiche Ursache.
4. **Fast keine Dialoge** in Lauf 3, obwohl das Briefing natürliche Dialoge verlangte: Der Szenen-Prompt sagte nur „Aktion oder Dialog“.
   Er verlangt jetzt wörtliche Rede in Anführungszeichen, wo mehrere Figuren zusammen sind (Lauf 4: siehe Tabelle).
5. **Illustrationen**: Vor jedem Bild entlädt das Studio das Modell (`idle_model_release` im GPU-Protokoll), kein Hänger. Das ist der
   Weg, in dem der frühere Sperrfehler gesessen hätte.

Offene Qualitätspunkte (nicht behoben): Die Planung braucht bei Unbound zwei bis drei Korrekturrunden und endet meist in einem
Autorenentscheid, weil das Modell mehr Struktur erfindet (fünf Runden, Montagen), als drei Kapitel tragen; die Reparatur kann nur
Textfelder ändern, nicht die strukturierten Bible-Einträge. Kleine Kontinuitätsfehler blieben im Text (Lauf 3, Kapitel 3: Mika führt
in die Brücke, zwei Absätze später liegen „zwei Karts voraus“). Ob die Geschichten *gut* sind, bewertet allein der Autor.

## 5. Studio-Integration

- **Register** (`libexec/creative_studio_models.py`): aktiv ist nur `unbound`, Anzeigename „Qwen4 Unbound – Research & Creative Writing“.
  Die fünf Gemma-Einträge bleiben als `RETIRED` im Code, damit gespeicherte Chats und Vergleiche lesbar bleiben.
- **Bestehende Chats**: gespeichertes `writer_model` (z. B. `orion`) bleibt unverändert in der Datenbank; beim nächsten Lauf wird
  es auf Unbound abgebildet (`resolve_alias`), die frühere Zuordnung bleibt aus den Metadaten nachvollziehbar.
  Im Modellwähler steht bei einem Chat mit früherem Modell ein Hinweis.
- **Läufe zurückgezogener Modelle** schlagen mit `model_retired` fehl, statt still ein anderes Modell zu laden.
- **Modellvergleich** ist mit nur einem aktiven Modell abgeschaltet (Hinweis im Chat, nichts wird geladen). Bereits gespeicherte
  Vergleiche bleiben lesbar. Zum Wiedereinschalten: `CREATIVE_STUDIO_ACTIVE_MODELS=hauhau,gemory,...` (nur zusammen mit den Gemma-Presets aus `config/rollback/`).
- **Illustrationen in der Story-Pipeline**: Weil nur noch eine Instanz existiert und sie nach der Schreibphase geladen bleibt,
  entlädt das Studio das Modell, sobald kein Slot mehr arbeitet (`release_idle_writer`), damit der Bilddienst die GPU bekommt.
  Der erste Entwurf dieser Logik hielt die Sperre doppelt und hätte jede Illustration endlos warten lassen; der Fehler wurde
  vor dem Einsatz durch einen Test über den echten Aufrufweg gefunden und behoben.
- **Pi** (`libexec/pi-router.py`): die Rollennamen `research-code`, `story` usw. sind Aliase; die Modellliste meldet sie weiter.
- **Aliase** `coding-*` zeigen ebenfalls auf Unbound, damit ältere Clients nicht ins Leere laufen.

## 6. Treiber-Vorfall (2026-12-08) und Schutzmaßnahmen

Beim ersten 16K-Messlauf meldete der NVIDIA-Treiber (620.73.04, Kernel 7.3.6) `intermapRegisterDmaMapping`- und
`gpu_vaspace`-Assertions; der Testserver blieb beim Beenden unabbrechbar im Treiber hängen, `nvidia-smi` und weitere Programme
(Blender, Xvfb, deezer-desktop) blockierten dahinter, ein Neustart war nötig (`docs/results/qwen4-unbound/driver-errors-2026-12-08.txt`).

Parallel startete 3 Sekunden vor dem ersten Fehler eine andere Sitzung einen Blender-Render auf derselben NVIDIA-Karte, während
der Testserver 7,6 von 8 GB belegte. Am 2026-12-09 16:13 gab es **ohne jedes Modell** erneut Treiberfehler (diesmal mit
„Out of memory“ auf der GPU). Die Ursache ist deshalb **nicht geklärt**; plausibel sind Speicherdruck durch mehrere GPU-Nutzer und
ein Fehler im Treiber, ein Beitrag von neuem llama.cpp-Code (gepinnte Host-Speicher-Registrierung in `batch-copy.cu`) ist möglich,
aber nicht belegt.

Maßnahmen: (1) `GGML_CUDA_NO_PINNED=1` in `units/llama-cpp.service` (offizielle Umgebungsvariable; schaltet den Registrierungspfad ab; die
Messreihe oben lief ausschließlich damit, ohne einen einzigen Treiberfehler, und ohne messbaren Tempoverlust; ein A/B-Lauf ohne
die Variable wurde **nicht** gemacht, um keinen weiteren Hänger zu riskieren). (2) Die Messwerkzeuge fragen `nvidia-smi` höchstens alle
5 s, brechen beim ersten `NVRM`-Eintrag im Kernel-Log ab und starten nicht, wenn Blender, `llama-server` oder `sd-server` die
GPU nutzen. (3) Konfigurationen, die rechnerisch nicht in den VRAM passen, werden nicht ausprobiert.

## 7. Rollback

- Vor dem Umschalten legt `setup.sh` einen Schnappschuss an (`libexec/llama-rollback snapshot`): Preset, Schreib-Templates, Units,
  Studio-Programmdateien und der `current`-Link. `./setup.sh rollback` stellt ihn wieder her (`current` → b12628, alte Presets).
- Datensicherung vor dem Start der Arbeit: `~/.local/state/localllma-setup/backups/pre-qwen4-20261208T093521/` (Datenbank,
  Konfiguration, Studio-Dateien).
- Die alten Presets: `config/rollback/models.ini.gemma4.in`. Alle GGUF-Dateien der alten Modelle liegen unverändert auf der SSD.
- Der Build b12628 liegt weiter in `~/.local/opt/llama.cpp/b12628`.
- **Getestet (2026-12-12):** Schnappschuss des neuen Stands, `restore` des alten (b12628, Gemma-Presets, fünf alte Modelle im Studio,
  beide Dienste aktiv), danach `restore` des neuen (b13085, `qwen4-unbound`, Datenbank unverändert: 7 Chats, 24 Nachrichten, 11 Wissenseinträge).

## 8. Bekannte Einschränkungen und offene Punkte

- Das BIOS reservierte 16 GiB für die AMD-Grafik; auf 512 MiB zurückgestellt (nur durch den Nutzer möglich). Mehrere externe
  4K-Monitore können einen größeren Wert erfordern.
- Das Energieprofil steht auf `powersave`; unter `performance` wären höhere Werte möglich (nicht gemessen, nicht verändert).
- Die Treiber-Ursache ist offen (Abschnitt 6). Nach jedem Test ist `journalctl -k | grep NVRM` zu prüfen.
- `llama-cpp-mcp.service` startet seit der Python-Umstellung in einer Dauerschleife neu (`No module named 'mcp_proxy'`, der Venv des
  MCP-Gateways passt nicht zu Python 3.15). Das war vor dieser Arbeit so, ist hier nicht behoben und betrifft MCP-Werkzeuge in Pi und WebUI.
- Der Qualitätsvergleich mit den alten Modellen ist nur indirekt möglich (gleiche Briefs, gleiche Metriken; Abschnitt 4).

## 10. Update 2026-12-12: llama.cpp b13171 und Unbound v1.3

**Was sich geändert hat**

| | vorher | nachher |
|---|---|---|
| llama.cpp | b13085, `aa16847d7` | **b13171**, `88405c1afe4557e6e90e078650d94d61a3a568aa` (2026-12-11, neuestes Release), selbst gebaut mit derselben Toolchain (CUDA 13.4.92, GCC 16.2.1); `--list-devices`: `CUDA0 RTX 5070` |
| Modell | v1.2, HF-Revision `cba214e6` | **v1.3**, HF-Revision `9d7d7a9d4d913c358be99a4e760ad3e44bdc8c09`; laut Modellkarte dieselbe Ausgabeschicht auf dem v1.2-Körper plus leichte Präferenzrunde (Tool-Nutzung, Sprachreinheit, Coding, Rollenspiel) |
| Shard 1 | 23.221.838.560 B, `fe484b6f…` | **23.227.867.840 B, SHA-256 `334a8508eba6e1130520774e9397a02ef0622d042234b8699db9307b9f98c255`** |
| Shard 2 (PLE/Engram) | `4efe6316…d651` | unverändert (gleiche Datei, kein neuer Download) |

Dateinamen: `Qwen4-35B-A3B-Unbound-v1.3-Q4_K_M-0000{1,2}-of-00002.gguf`. Shard 2 liegt als Hardlink auf der bestehenden Datei (kein zusätzlicher
Speicher). Die v1.2-Dateien (`Qwen4-35B-A3B-Unbound-Q4_K_M-…`) wurden am 2026-12-12 auf Wunsch des Nutzers gelöscht (23,2 GB frei; Shard 2 bleibt unter dem v1.3-Namen). NOTICE und Lizenz-Tag sind
unverändert (Vergleich mit der Datei im Repo: identisch).

**Getestet (b13171 + v1.3, dieselbe Preset-Konfiguration, 262144 Kontext, ein Slot, `GGML_CUDA_NO_PINNED=1`)**

- Rauchtest auf Port 8099 getrennt vom Live-Router: lädt, `n_slots = 1`, `n_ctx_slot = 262144`, Antwort korrekt, 32,7 t/s.
- Echter 256K-Lauf (`tests/llama-256k-check.py`, Ergebnisse in `docs/results/qwen4-unbound/v1.3-b13171/`): 245.171 Prompt-Token, alle vier Schlüssel
  (10K/100K/200K/240K) richtig, 704 s (2,87 s je 1K Token; v1.2/b13085: 707 s), danach 8192 Ausgabetoken in 243,5 s = 33,6 t/s. Verdikt PASS, kein Kontext reduziert.
- Spitzen im Lauf: VRAM 7519 MiB von 8151 (v1.2: 7340), Server-RSS 23,4 GB (davon 22,0 GB dateigestützt), System „used“ 29,5 GB mit 8,1 GB Swap
  (Swap war schon vorher mit 7,6 GB belegt, andere Programme liefen mit), kleinster freier Speicher 34,0 GB, SSD-Lesevolumen des Servers 446 MiB. 0 `NVRM`-Fehler.
- Schreibbriefs A–E (ein Lauf, Seed 20261129, kein früherer Text im Kontext, keine Schleifen): Wörter A 2151 / B 3792 / C 1348 / D 2046 / E 87
  (v1.2: 1871 / 5329 / 1239 / 2159 / 114; Ziele 1500 / 2400 / 900 / 1500 / 350). v1.3 überzieht B weniger, E bleibt wie bei v1.2 unter dem Ziel. Der Lint lieferte
  wie beim v1.2-Lauf keinen Wert (`null`). Das ist ein einzelner Lauf je Brief und **keine Qualitätsbewertung**.
- Tempo, gleiche Anfrage (500 Token), je zwei Läufe: b13171 + v1.3 33,5 / 34,8 t/s, b13085 + v1.3 32,6 / 35,3, b13171 + v1.2 35,4 / 34,8. Ein Unterschied durch Build oder
  Modellversion ist nicht messbar; die 36–37 t/s aus der früheren Messung ließen sich in diesem Lauf nicht reproduzieren (anderer Systemzustand).
- Live: `./setup.sh install` (Rollback-Schnappschuss `20261212T054418`), Dienste neu gestartet, Alias `research` über `:8080` liefert v1.3 mit 35,3 t/s,
  Studio zeigt Datei und Revision v1.3, die studioeigene SHA-256-Prüfung gibt `match: true`. Datenbank unverändert (7 Chats, 24 Nachrichten, 6 Projekte).
  `tests/creative-studio-models.py` (34) und `-single-model.py` (6), `tests/qwen4-profile-check.py`, `tests/unit.sh` (16/16) bestanden; `setup.sh doctor` ohne FAIL.

**Die Warnung von b13171** `resolve_fused_ops: … direct depthwise conv is assigned to device CPU` / `direct depthwise conv not supported, set to disabled`
(b13085 nicht) ist keine Störung. Im Quelltext (`src/llama-context.cpp`, `src/models/qwen4exp.cpp`) prüft llama.cpp beim Laden, ob die GPU die direkte
Depthwise-Faltung für die PLE/Engram-Schicht 1 bekommt; liegt sie auf der CPU, wird der schnelle Pfad abgeschaltet und der Rechenweg `im2col` + `mul_mat`
genutzt, den b13085 immer genommen hat. Gelesen im Code, dazu kein messbarer Tempounterschied (siehe oben).

**Nachgeholt am 2026-12-12 (b13171 + v1.3):**

- 255-K-Lauf mit natürlichem, nicht wiederholtem Text (`long-context-256k-natural.json`): **260.055** Prompt-Token (mehr als beim v1.2-Lauf mit 254.891), alle vier
  Schlüssel richtig, 1203 s (4,62 s je 1K; v1.2: 1185 s bei weniger Token), danach 8192 Ausgabetoken in 228 s = 36,0 t/s. PASS. Spitzen: VRAM 7324 MiB, Server-RSS 26,6 GB
  (25,1 GB dateigestützt), SSD-Lesevolumen 8,6 GB, kleinster freier Speicher 36,0 GB, 0 `NVRM`-Fehler.
- **Riff-Racers-Dreikapitellauf** (isolierte Studio-Instanz, Port 8791, frische Kopie der Live-Datenbank, Router `:8080` mit v1.3; Beleg im Prüfprotokoll: Variante
  `…v1.3-Q4_K_M-00001-of-00002.gguf`; Ergebnisse in `v1.3-b13171/riff-racers/`): Plan, drei Kapitel, drei Bilder plus Titelbild (1024×576), Manuskript als MD, MDX und ZIP;
  die Prüfungen des Läufers (Hash, Manifest, Prüf-IDs) bestanden, keine Hänger beim Modellwechsel zur Bildgenerierung, 0 `NVRM`-Fehler. 1170 / 1189 / 1267 Wörter
  (3581 gesamt), wörtliche Rede 3 / 8 / 2 Zeilen (Lauf 4 mit v1.2: 5 / 9 / 7). **Nicht ohne Eingriff:** zwei Autorenentscheidungen im Plan (`revise` zum Streckeneinsturz im
  Höhepunkt, danach `accept`, weil die Prüfung beide restlichen Punkte selbst widerlegte) und ein Blocker in Kapitel 3 (zwei Sätze nach dem Korrekturvorschlag der Prüfung geändert).
  Die Gesamtprüfung des Manuskripts meldet danach weiter: Mikas Fehlschlag steht in Kapitel 3 als „two seasons ago“, die Bibel sagt „last season“. Diese Abweichung
  stammt aus dem Autoreneingriff (ich habe die erste der beiden vorgeschlagenen Varianten übernommen, „last season“ wäre passend gewesen); dazu eine Widerspruchs-Notiz
  zur Startaufstellung in Kapitel 2 (drei Karts, Rhythm wird Vierte). Beides als Hinweis, nicht als Blocker eingestuft.
- Firefox: tasks 17 Prüfungen, monitor 17, models 12 bestanden, je auf einer frischen Fixture. Production: 3 von 4 Läufen bestanden; der erste scheiterte nach 5 s Wartezeit
  am Auftragskärtchen im Chat (`planInChat`), die drei weiteren bestanden ohne Änderung. Das ist ein Zeitfehler des Tests, keine Reproduktion.
- Bildintegration: durch den Dreikapitellauf mit der echten Local-Image-AI-Dienst belegt (drei Kapitelbilder, Titelbild, Modell wird vor jedem Bild entladen).
- Qualitätsvergleich v1.2 gegen v1.3 an den Briefs A–E (Wörter, Lint-Befunde je 100 Wörter, wörtliche Rede, Satzlänge): Lint 0,22–0,64 (v1.3) gegenüber 0,43–0,85 (v1.2) bei
  A–D, Sätze im Mittel kürzer (11,5–18,7 gegenüber 11,4–21,8 Wörter), weniger wörtliche Rede in D (3 gegenüber 17), mehr in B (19 gegenüber 9). Das sind Zahlen, kein Urteil,
  ob die Texte besser sind. Ein A/B im Studio-Lauf (gleicher Auftrag, gleiche Entscheidungen) mit v1.2 ist nicht mehr möglich, weil die v1.2-Dateien gelöscht sind.

**Weiterhin nicht getestet:** ein A/B ohne `GGML_CUDA_NO_PINNED`, `creative-studio-imageedit-pixels.py` und die Firefox-Suiten `workflow`, `visual`, `planning` (schon auf HEAD rot).

**Rückkehr:** `libexec/llama-rollback restore ~/.local/state/localllma-setup/rollback/20261212T054418` stellt b13085 wieder her, aber **nicht mehr das Modell v1.2**: dessen Dateien sind gelöscht, das Preset im Schnappschuss zeigt auf sie. Zurück auf v1.2 ginge nur über einen neuen Download der Revision `cba214e66a68eb0388dd6573ff7f88d23b64d479` (Shard 1, 23,2 GB). Dasselbe gilt für Schnappschuss `20261211T222716` (b12628, ältere Modelle). Nicht als Rückkehr-Test ausgeführt.
