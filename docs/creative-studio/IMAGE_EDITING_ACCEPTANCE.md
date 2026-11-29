# Bildbearbeitung im Chat: Bestandsaufnahme und Abnahme

Stand: 2026-11-28. Funktion: [IMAGE_EDITING.md](IMAGE_EDITING.md). Alle Bilder, Protokolle und Datensätze der echten Läufe liegen in
`output/image-editing-acceptance/` (nicht versioniert).

## 1. Bestandsaufnahme (Phase 1)

**Bilddienst** (`~/dev/github/local-image-ai-service`, Atelier). Nicht verändert; sein Arbeitsverzeichnis enthält fremde, uncommittete Änderungen, die unberührt blieben.

- Studio-API auf `127.0.0.1:7861`, ohne API-Schlüssel konfiguriert. `POST /studio/api/uploads` (PNG/JPEG/WebP, höchstens 12 MiB und 16 Megapixel, EXIF-Ausrichtung, Re-Encoding zu RGB-PNG),
  `POST /studio/api/jobs` mit `mode` `text|img2img|inpaint`, `image_id`, `mask_id`, `strength`, `feather`, `preset`, `Idempotency-Key`; Vorlagen unter `/studio/api/templates`; Warteschlange mit
  einem GPU-Slot (`generation`-Lock), Aufträge in SQLite, nach Neustart „fehlgeschlagen“ statt wiederholt.
- Das Ergebnis eines `inpaint`-Auftrags wird mit dem Original zusammengesetzt (Maske nach innen weichgezeichnet): Pixel außerhalb der Maske bleiben identisch.
- Die Ausgabe hat die Auftragsgröße (Vielfache von 64, 256–1024, Fläche ≤ 1,1 MP; größere Maße nur mit Beleg). Es gibt keinen Alpha-Kanal bei Bearbeitungen, keinen Freisteller und keine Bilderkennung.
- Stil-Presets (`presets()`, 16 + „Custom“) sind reine Textzusätze, die der **Client** an den Prompt hängt. Rezepte (72 im laufenden Katalog) enthalten Modell und Komposition, erlauben `img2img`, aber ihr
  `compose` nimmt kein `mask_id` an.
- Freischaltung: `Studio.prepare` lehnt einen Modus ab, der nicht in `verification.json` (Beleg je Modell, gebunden an Fingerabdruck von Laufzeit und Modelldateien) steht.
  `scripts/verify-modes.py` erzeugt den Beleg mit **einem** 512-px-Testauftrag je Modus und verlangt nur ein dekodierbares PNG in richtiger Größe. Es verlangt den gestoppten Dienst.

**Live-Katalog (2026-11-28)**: Fünf Modelle installiert, alle mit `img2img` **und** `inpaint` verifiziert:

| Modell | Bearbeitungsstärke (Standard) | freigegebene Größen | geladen |
| --- | ---: | ---: | --- |
| MOSS SFT (`moss`) | 0,75 | 16 | ja |
| Anima Aesthetic 1.1 (`anima`) | 0,65 | 17 | nein |
| Z-Image (`z-image`) | 0,7 | 14 | nein |
| Z-Image Turbo (`z-image-turbo`) | 0,55 | 13 | nein |
| FLUX.2-klein · Pixel Art (`flux-pixel`) | 0,8 | 0 | nein |

Ältere Modelle in `verification.json` (Krea, Qwen, PSX …) sind nicht mehr installiert und werden nicht verwendet.

**Creative Studio**: Chat-Eingabe ohne Anhänge, Bildaufträge über `queue_image` → `advance_image` (GPU-Prüfung, Idempotency-Key, Wiederaufnahme), `image_request_from` kannte `mode`, `image_id`,
`mask_id`, `strength`, `feather`, `preset` schon, Uploads und Masken gab es nicht. Der Klassifizierer `requested_action` hat „Bild bearbeiten“ nicht von „Bild erzeugen“ unterschieden.

**Entscheidung.** Keine Änderung am Bilddienst nötig: Das Studio ergänzt Upload, Bereinigung, Größenanpassung, Maskenabbildung, Absichtserkennung, Versionsbaum, Prüfungen und Oberfläche und nutzt Atelier-Upload, Warteschlange und Katalog unverändert.

## 2. Automatische Tests

| Suite | Ergebnis |
| --- | --- |
| `tests/creative-studio-imageedit.py` (Einheit + Integration gegen den echten Server) | 63 von 63 |
| `tests/creative-studio-imageedit.mjs` (Firefox, inklusive axe WCAG 2.0 A/AA, 2.1 A/AA, 2.2 AA) | 31 von 31 |
| bestehende Python-Suiten (chat, content, knowledge, organizer, plan, quality, regenerate, revisions, story, tasks, visual, monitor) | grün |
| `creative-studio-writing.py`, `-production.py` | je 1 bekannter Fehlschlag auf unverändertem HEAD (`test_intent_routes_before_subject_and_research_words`, `test_installed_skills_resolve_for_the_planning_phase`) |

Abgedeckt (Nummern des Auftrags): Upload PNG/JPEG/WebP, Drag-and-drop, Zwischenablage, ungültige und zu große Datei, Persistenz nach Neustart (1–8); Freitext ohne Preset, Preset, Chatbild als Vorlage,
Modellwahl, unverifizierter Modus, Maskenübertragung auf den Pixel, Stärke nur bei Unterstützung (9–15); Original erhalten, mehrere Varianten, Wechsel, Vergleich, Download (16–20); Dienst nicht erreichbar,
GPU belegt, Modell ohne Inpainting, Auftrag länger als der Browser wartet, Neustart des Studios und des Bilddienstes, keine Doppelaufträge, vorhandene Bilder bleiben (21–27).
Das Sicherheitsverhalten (Name als Pfad, Bomben, SVG/HTML als PNG, fremde Origin, ungültige IDs) prüfen `Uploads` und `UploadValidation`.

Der Stellvertreter (`tests/creative_studio_atelier_fake.py`) beweist nur, dass das Studio die Schnittstelle richtig bedient. Qualität belegen allein die echten Läufe.

Zwei Fehler fanden erst die echten Läufe und nicht die Stellvertreter-Tests: (1) die Fläche-markieren-Frage beendete den Maskeneditor durch ein verspätetes `close` des vorherigen Dialogs
(behoben, Test 15b), (2) der erste Standard-Prompt für „Entfernen“ entfernte nichts (siehe Test C).

## 3. Echte End-to-End-Tests

Isolierte Studio-Instanz aus dem Repo-Code (leere Datendatenbank, Port 8794) vor dem **echten** Bilddienst und der echten GPU (RTX 5070 Laptop, 8 GB), bedient über die echte Oberfläche in Firefox.
Eingaben: öffentliche Beispielbilder des Bilddienstes (`studio/public/recipe-examples`, selbst Ausgaben des lokalen Dienstes), keine privaten Fotos. Alle Läufe MOSS SFT, 50 Schritte, CFG 3, Sampler `euler`.

### Test A – ohne Preset (Beleuchtung)

- Eingabe: `photo-landscape.webp` (Küste mit Leuchtturm, 1024 × 701), als WebP hochgeladen. Anweisung: „Ändere nur die Beleuchtung: Es soll Nacht sein, mit hellem Mondlicht. Die Landschaft bleibt gleich.“
- Verwendet: `moss`, `img2img` (Grund: bereits geladen), Größe **1024 × 704** (Seitenverhältnis 1,46 : 1 erhalten, ohne Beschnitt), Stärke **0,38** (halbe Modellstärke, weil „nur“), Seed 559481864. Kein Preset, kein Stilzusatz.
- Dauer: 47,5 s im Dienst, 86 s gesamt. Prüfungen: Datei, Größe, nicht leer, Modus, Vorlage, Modell ok; 25 % der Fläche deutlich verändert.
- Ergebnisdatei: `output/image-editing-acceptance/A/result.png` (Atelier-Bild `ca8336fa8bfd472a9b756e0cac9ac70d`).
- **Qualität: teilweise.** Komposition und Motiv bleiben (Leuchtturm, Klippe, Felsen). Das Sonnenlicht ist weg, das Bild dunkler und kühler, aber es wirkt nicht wie Nacht mit Mond.
  Mit **Stärker ändern** (gleicher Seed): 0,58 zeigt Mond und dunkleren Himmel, 0,78 zeigt Nacht mit Mond, aber die Landzunge hat sich verändert und der Leuchtturm fehlt (`A-stronger/`).
  Das ist ein echter Zielkonflikt zwischen Erhaltung und Anweisungstreue, den das Modell nicht auflöst. Das Studio zeigt ihn und gibt die Stellschraube.

### Test B – mit Preset (Visual Profile „Low-Poly Concept Art“)

- Eingabe: `photo-interior.webp` (Leseecke, 832 × 576). Anweisung: „Gestalte das Bild um. Der Raum und die Möbel bleiben erhalten.“ Profil gewählt (freiwillig).
- Verwendet: `moss` (vom Profil vorgegeben), `img2img`, **832 × 576** (13 : 9 erhalten), Stärke 0,6, Seed 772326288. Das Profil hängt seinen Stiltext an den Prompt („late-1990s low-poly 3D video game artwork …“).
- Dauer: 42,6 s im Dienst, 78 s gesamt. 35 % der Fläche deutlich verändert. Ergebnis: `B/result.png` (`3afe30f64fe74ebf87155fe991bc57ac`).
- **Qualität: mäßig.** Raum, Fenster, Regale und Sessel bleiben erkennbar, die Farbwelt ändert sich, der Sessel ist kantig. Als Low-Poly-Stil liest es sich nicht überzeugend, es ist eine leichte Stilisierung.

### Test C – lokaler Eingriff mit Maske

- Eingabe: `photo-street.webp` (Fahrradwerkstatt, 832 × 576). Anweisung: „Entferne das Fahrrad im Hintergrund rechts. Der Mann und das Fahrrad im Vordergrund sollen unverändert bleiben.“
  Das Studio fragte nach einer Fläche; sie wurde mit der Maus im Editor gemalt (6,7 % der Fläche).
- Verwendet: `moss`, `inpaint`, 832 × 576, Stärke 0,95, weicher Rand 8, Seed 1416775177, Negativ-Prompt „Fahrrad“. Dauer 63,8 s im Dienst, 102 s gesamt. Ergebnis: `C/result.png` (`f04acb2437c54166bca17724d512d60e`).
- **Die Maske ist exakt:** „Außerhalb der Markierung unverändert (0 von 401.733 Pixeln weichen ab)“. Der Mann und das Vordergrundrad sind Pixel für Pixel identisch, die veränderte Region deckt sich mit der Markierung.
- **Qualität des Inhalts: mäßig.** Das Fahrrad ist entfernt. Die Füllung ist ein unscharfer Straßenhintergrund mit hinzugedichteten Pollern und ein hellerer, im Ton abweichender Streifen mit sichtbar weichem Rechteckrand.
- **Der erste Prompt war schlecht** („the same scene, the area filled with the natural surrounding background …“): Er hat das Fahrrad nicht entfernt, sondern einen Steinblock, ein grünes Gebilde und ein halbes Rad erzeugt (`C-first-run-old-prompt/`, `C-experiments/`).
  Ich habe zwei konkrete Formulierungen mit je drei Seeds gemessen. Beide entfernten das Fahrrad in allen 6 Läufen. Die gewählte („an empty, out-of-focus background that continues the surrounding scene, only ground, walls or sky, no objects …“)
  lieferte zweimal einen plausiblen unscharfen Hintergrund und einmal ein gelbes Absperrgitter, die andere einmal einen Hintergrund, einmal ein Gitter und einmal ein Kachelmuster. Die Füllung ist also zufallsabhängig.
  Derselbe Prompt mit englischem Negativ-Prompt („bicycle, bike, wheel, object“) ließ in einer Stichprobe ein Fahrrad neu entstehen. Eine Stichprobe je Variante ist nicht belastbar; deshalb wird der Objektname unverändert als Negativ-Prompt verwendet.

### Zusammenfassung der Fähigkeiten

| Fähigkeit | Ergebnis |
| --- | --- |
| Echte `img2img`-Aufträge ohne Preset | funktioniert, Modell- und Parameterwahl nachvollziehbar |
| Echte Aufträge mit Visual Profile | funktioniert, Stil nur teilweise erreicht |
| `inpaint` mit Maske aus dem Editor | Maske und Erhaltung außerhalb exakt, Füllung mäßig und von Seed abhängig |
| Verifizierte Modi | geprüft über den Live-Katalog, nichts stillschweigend freigeschaltet |
| Transparenz, Bildbeschreibung | **nicht verfügbar**, werden begründet abgelehnt |

## 4. Bekannte Qualitätsgrenzen

- Die lokalen Modelle sind Text-zu-Bild-Modelle mit Bildvorlage, keine anweisungsfolgenden Editoren. Die Anweisung wird nicht „ausgeführt“, sie fließt als Beschreibung in den Prompt (deutsch eingegeben, ohne Übersetzung).
  Ergebnisse hängen stark von Stärke, Seed und Wortlaut ab. Die Karte zeigt den verwendeten Prompt, und **Erweitert** erlaubt einen eigenen.
- Ohne Maske sind „nur X ändern“ und „Y bleibt unverändert“ nicht garantiert. Das Studio sagt es und misst den veränderten Flächenanteil.
- Entfernen und Ersetzen füllen mit erfundenem Inhalt. Der Rand der Fläche ist oft sichtbar. Bei Händen, Gesichtern und Identität gibt es keine Prüfung und kein Versprechen.
- Die Ausgabegröße ist durch die freigegebenen Modellgrößen begrenzt (meist höchstens 1024 px). Sehr große Originale kommen verkleinert heraus.
- Keine Hintergrund-Freistellung und kein Alpha-Kanal. Kein Hochskalieren. Keine Bilderkennung.
- Der Beleg `verified_modes` ist ein Rauchtest (ein 512-px-Lauf), kein Qualitätsnachweis.

## 5. Offene Einschränkungen

- **Nicht ausgeliefert und nicht committet.** Die Funktion läuft nur im Arbeitsverzeichnis und in isolierten Instanzen. Das Live-Studio (:8700) und der installierte Bilddienst wurden nicht verändert.
  Zum Ausliefern: Datenbankmigration (Schema 8 → 9, automatische Sicherung `studio-before-v9-*`), neues Modul `creative_studio_imageedit.py` (steht in `cmd_install`), neues Web-Bundle, Neustart.
- Originale aus Uploads erscheinen im Versionsvergleich, nicht in der Bibliothek (die zeigt nur Bilder des Bilddienstes). Ergebnisse erscheinen dort.
- Ein beim Anhängen gewähltes, aber nie gesendetes Bild wird nach einem Neuladen der Seite nicht wieder in die Eingabe gesetzt (die Datei bleibt 48 Stunden gespeichert).
- Die Maske für ein beschnittenes Seitenverhältnis wird am Original gemalt. Liegt sie ganz im abgeschnittenen Rand, lehnt das Studio mit „Markiere zuerst die Fläche“ ab.
- Keine Anbindung eines Hochskalierers, eines Hintergrundentferners oder eines anweisungsfolgenden Editors. Das wäre die wirksamste Verbesserung für Entfernen/Ersetzen, aber ein neues Modell (nicht ungefragt installiert).
- **Bestehendes Rennen im Listenaufbau (nicht von mir behoben).** Die Chatliste zeigt den Ordnernamen nur, wenn die Ordnerliste vor den Zeilen eintrifft. Eine zusätzliche Anfrage beim Start
  verschob das Timing so, dass `creative-studio-lists.mjs` (Check 1) deterministisch scheiterte. Die Bearbeitungsoptionen werden deshalb erst beim ersten Fokus im Eingabefeld geladen.
  Die Ursache liegt im Listencode (`organizer.ts`: die Zeilen werden nicht neu gezeichnet, wenn die Ordner nachkommen) und kann sich bei langsamer Antwort auch ohne meine Änderung zeigen.
- **Folgen der echten Tests im Bilddienst:** 17 Testbilder (alle MOSS, ein Satz Fotos aus Test A/B/C, Wiederholungen und Prompt-Messreihen) liegen jetzt in der Galerie des Bilddienstes. Die Modellkonfiguration (`active_model: moss`) blieb unverändert.
  Es wurde nichts gelöscht.
