# Modell-Lizenzen und Herkunft (Stand 2026-12-08)

Revisions-Pins sind die beim Download verwendeten HF-Commits. Kommerzielle
Verwendbarkeit bewertet am 24.11.2026 gegen die HF-Repo-Tags und die
offizielle Google-Gemma-4-Lizenzlinie.

## 0. Aktiv seit 2026-12-08: Qwen4 Unbound — nokeepai/Qwen4-35B-A3B-Unbound-GGUF

- Dateien: `Qwen4-35B-A3B-Unbound-v1.3-Q4_K_M-00001-of-00002.gguf` (23.227.867.840 B, SHA-256 `334a8508…8c255`) und
  `…-00002-of-00002.gguf` (14.080.315.584 B, SHA-256 `4efe6316…d651`); Revision `9d7d7a9d4d913c358be99a4e760ad3e44bdc8c09` (v1.3; NOTICE und Lizenz-Tag unverändert gegenüber v1.2; Shard 2 ist byteidentisch zu v1.2 und unter dem v1.3-Namen als Hardlink abgelegt).
- Repo-Lizenztag: `apache-2.0` (Basis `Qwen/Qwen4-35B-A3B`, ebenfalls Apache 2.0) **plus eine Namensnennung im NOTICE**
  (`docs/licenses/Qwen4-35B-A3B-Unbound.NOTICE`): „Qwen4-35B-A3B-Unbound by nokeep, https://nokeep.ai“, sobald das Modell oder
  eine Ableitung anderen angeboten wird. Für die eigene lokale Nutzung ist keine Nennung nötig.
- Bewertung: Lokaler Betrieb OK. Kommerzielle Weitergabe: nur mit der NOTICE-Nennung; **rechtlich nicht geprüft**.
- Der Herausgeber gibt an, dass das Modell (abliterated) auch schädlichen Anweisungen folgt. Lokal nicht überprüft.

Die folgenden Abschnitte 1–4 beschreiben die **stillgelegten** Gemma-4-Modelle (Dateien bleiben auf der SSD).

## 1. research-code — HauhauCS/Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-MTP

- Datei: `Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-Q4_K_M.gguf`
  (16.796.015.520 B), Revision `f9093662a2e7ae0503f637088bc96f77a1a70c83`
- Repo-Lizenztag: `license: gemma` (Googles proprietäre „Gemma Terms of
  Use“, nicht Apache)
- Basis: `google/gemma-4-26B-A4B-it`,
  Revision `4d7ae4984b7d…`, Tag `license: apache-2.0`; die offizielle
  Gemma-4-Linie ist laut ai.google.dev/gemma/terms unter Apache 2.0
  veröffentlicht („For Gemma 4 terms, see the Gemma 4 license“).
- **Ungeklärter Prüffall:** Das Quant-Repo trägt `license: gemma`
  (Terms-of-Use-Linie der Gemma-1…3-Ära), obwohl die Gemma-4-Basis Apache
  2.0 trägt. Eine auflösende Erklärung im Repo fehlt.
- Bewertung: Lokaler Betrieb OK. **Kommerzielle
  Produktionsfreigabe: BLOCKED**, bis die Diskrepanz Repo-Tag vs.
  Apache-Basis geklärt ist. Die Gemma Terms of Use erlauben zwar
  kommerzielle Nutzung mit Redistribution-Auflagen, aber die
  Kette google(Apache) → HauhauCS(Terms) ist widersprüchlich dokumentiert.
- Alternativpfad bei Klärungsbedarf: das Basisquant direkt von Google oder
  ein apache-getaggtes Gemma-4-26B-A4B-Quant verwenden.

## 2. story — UltimateIntent/Gemory-26B-A4B-GGUF

- Datei: `Gemory-26B-A4B-Q4_K_M.gguf` (16.796.016.096 B),
  Revision `a8bb79d670874513c76a56f341f6cdba62615744`
- Repo-Lizenztag: `license: apache-2.0`; README verweist auf die offizielle
  Gemma-4-Model-Card und Huihui-Basis als Apache-2.0-Quelle.
- Kette: google/gemma-4 (Apache 2.0) → Fine-Tune (Apache 2.0) → mradermacher-artige
  GGUF-Qants. **Kommerzielle Verwendung: OK** (Apache 2.0, NOTICE/Attribution
  bei Weitergabe beibehalten).
- Sampler-Hinweis der Modellkarte: Q4-Varianten sind sampler-sensitiv;
  BF16 und Q4 shippen bewusst unterschiedliche
  Temperatur-Defaults (Q4 gut bei ~0,2–0,7, BF16 eher 0,8–1).
  Frontend-Overrides möglich; für Story-Rollout gemessen statt geraten.

## 3. article — mradermacher/gemma-4-Ortenzya-…-i1-GGUF

- Datei: `gemma-4-Ortenzya-The-Creative-Wordsmith-31B-it-uncensored-heretic.i1-Q4_K_M.gguf`
  (18.687.064.288 B, ungesplittet, Imatrix), Revision
  `51774f0ee14665c9b18b7bef9b60f6899eb9687e`
- Repo-Lizenztag: `license: apache-2.0`; Basis
  `llmfan46/gemma-4-Ortenzya-The-Creative-Wordsmith-31B-it-uncensored-heretic`
  (`license: apache-2.0`, Revision `5e93f3877d37…`), seinerseits
  Fine-Tune von Gemma 4 (Apache 2.0).
- Kette durchgängig Apache 2.0. **Kommerzielle Verwendung: OK.**
- 31B-dense: langsamer als die 26B-A4B-MoEs; für lange Prosa messen
  (Dekoderrat, RAM-Spitze), nicht auf die leichte Schulter nehmen.

## 4. Schreibkandidaten (Stand 2026-11-29, nur interne Tests)

Drei weitere Gemma-4-26B-A4B-Feinabstimmungen für den Modellvergleich im Studio (`docs/creative-studio/MODEL_COMPARISON.md`). Lizenz- und
Uncensored-Status stehen im Register getrennt. **Keine kommerzielle Freigabe** für eines der fünf Schreibmodelle; Weitergabe nur nach eigener Prüfung.

### vain — Ozili/Gemma-4-Vain-26B-A4B-GGUF

- Datei: `Gemma-4-Vain-26B-A4B-Q4_K_M.gguf` (16.796.015.424 B), Revision `4983daf2e3fc6b0e9bf2ca273ecfbe32855b2973`,
  SHA-256 `23a4cfd2f4de6937aa1118638951701625ba1409e27aeb688f68dafc4dff8981` (== HF-LFS, lokal geprüft)
- Repo-Lizenztag `apache-2.0`. Basis laut Karte: `trohrbaugh/gemma-4-26B-A4B-it-heretic-ara-v2` (`apache-2.0`, Tags heretic/abliterated/uncensored) und
  `google/gemma-4-26B-A4B`. Eine LoRA, trainiert auf rund 17,6 Mio. Tokens kuratierter Prosa und Rollenspieltexte (Herkunft nicht dokumentiert), wurde in die
  Heretic-Basis eingemischt.
- Uncensored: vom Herausgeber so beschrieben („follows your lead rather than refusing“), lokal nicht geprüft.
- Bewertung: interner Betrieb in Ordnung. Kommerziell: **nicht freigegeben**, weil die Trainingstexte nicht belegt sind.

### vesper — mradermacher/Vesper-26B-A4B-Nocturne-GGUF

- Datei: `Vesper-26B-A4B-Nocturne.Q4_K_M.gguf` (16.796.018.336 B), Revision `78c581be14fcd79bb5a6dc05ed72a3af2938f287`,
  SHA-256 `cedfc2c20157a0eaaf7da9e009852eca9c763ffc57df1a2223db425ea329bc5a` (== HF-LFS, lokal geprüft)
- Repo-Lizenztag `apache-2.0`; Original `ReadyArt/Vesper-26B-A4B-Nocturne` (`apache-2.0`, Feinabstimmung von `google/gemma-4-26B-A4B-it`).
- Uncensored: **nicht bestätigt.** Die Modellkarte behauptet es nicht (Tags: nsfw, roleplay, mature); nach Angabe im Auftrag behält der Herausgeber die
  Ablehnungsmechanismen seiner Modelle. Das Modell kann ablehnen. Es ist ein Dark-Fiction-Vergleichskandidat.
- Bewertung: interner Betrieb in Ordnung. Kommerziell: nicht freigegeben (Apache-2.0 deklariert, nicht rechtlich geprüft).

### orion — bartowski/TheDrummer_Orion-26B-A4B-v1.1-GGUF

- Datei: `TheDrummer_Orion-26B-A4B-v1.1-Q4_K_M.gguf` (17.966.167.008 B), Revision `ecc1d958b6b4a83445ab80262965e151e00d97ac`,
  SHA-256 `b0374debf3034de2c149ef4e3c3d3f30b67d27df0158ef620a445c2598754813` (== HF-LFS, lokal geprüft). Original: `TheDrummer/Orion-26B-A4B-v1.1`
  (Revision `83d2c769e4c198714a442f4cc3a7400f776adb8b`), Basis `google/gemma-4-26B-A4B-it` (`apache-2.0`).
- **Lizenz ungeklärt:** Weder das bartowski-Repository noch das Original tragen einen Lizenztag oder eine Lizenzdatei, und die Modellkarte nennt keine.
  Aus der Apache-2.0-Basis folgt keine Lizenz für die Feinabstimmung.
- Uncensored: von Dritten so beschrieben; die Karte des Autors spricht von geringer Ausrichtung, nicht von einer bestätigten Eigenschaft.
- Bewertung: **nur interne Tests.** Keine Veröffentlichung von Texten als freigegeben, keine Weitergabe der Gewichte, keine kommerzielle Nutzung, bis der Autor eine
  Lizenz nennt.

Quellen: die Repositories oben, `https://ai.google.dev/gemma/docs/gemma_4_license`.

## Quellen

- https://ai.google.dev/gemma/terms (Gemma-4-Hinweis auf Apache-Linie)
- https://huggingface.co/google/gemma-4-26B-A4B-it
- https://huggingface.co/HauhauCS/Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-MTP
- https://huggingface.co/UltimateIntent/Gemory-26B-A4B-GGUF
- https://huggingface.co/mradermacher/gemma-4-Ortenzya-The-Creative-Wordsmith-31B-it-uncensored-heretic-i1-GGUF

SHA-256 der lokalen Dateien werden nach Download-Ende in
`~/restore/2026-11-24-gemma4-256k-migration/new-models-sha256.txt`
manifestiert und gegen die hier gepinnten Revisionen geprüft.
