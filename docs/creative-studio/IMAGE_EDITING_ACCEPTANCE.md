# Bildbearbeitung im Chat: Bestandsaufnahme und Abnahme

Stand: 2026-11-29 (Abschnitte 1 bis 5: Stand der ersten Auslieferung 2026-11-28, Abschnitt 6: Nachbesserung lokaler Änderungen). Funktion: [IMAGE_EDITING.md](IMAGE_EDITING.md). Alle Bilder, Protokolle und Datensätze der echten Läufe liegen in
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
| `tests/creative-studio-imageedit.py` (Einheit + Integration gegen den echten Server) | 90 von 90 (63 aus der ersten Auslieferung, 27 neue, siehe Abschnitt 6) |
| `tests/creative-studio-imageedit.mjs` (Firefox, inklusive axe WCAG 2.0 A/AA, 2.1 A/AA, 2.2 AA) | 34 von 34 |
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
| Transparenz | in der ersten Auslieferung abgelehnt, seit Abschnitt 6 lokal möglich (Freistellen mit Markierung) |
| Bildbeschreibung | **nicht verfügbar**, wird begründet abgelehnt |

## 4. Bekannte Qualitätsgrenzen

- Die lokalen Modelle sind Text-zu-Bild-Modelle mit Bildvorlage, keine anweisungsfolgenden Editoren. Die Anweisung wird nicht „ausgeführt“, sie fließt als Beschreibung in den Prompt (deutsch eingegeben, ohne Übersetzung).
  Ergebnisse hängen stark von Stärke, Seed und Wortlaut ab. Die Karte zeigt den verwendeten Prompt, und **Erweitert** erlaubt einen eigenen.
- Ohne Maske sind „nur X ändern“ und „Y bleibt unverändert“ nicht garantiert. Das Studio sagt es und misst den veränderten Flächenanteil.
- Entfernen und Ersetzen füllen mit erfundenem Inhalt. Der Rand der Fläche ist oft sichtbar. Bei Händen, Gesichtern und Identität gibt es keine Prüfung und kein Versprechen.
- Die Ausgabegröße ist durch die freigegebenen Modellgrößen begrenzt (meist höchstens 1024 px). Sehr große Originale kommen verkleinert heraus.
- Keine automatische Hintergrund-Freistellung (das Motiv wird markiert, siehe Abschnitt 6). Kein Hochskalieren durch ein Modell. Keine Bilderkennung.
- Der Beleg `verified_modes` ist ein Rauchtest (ein 512-px-Lauf), kein Qualitätsnachweis.

## 5. Offene Einschränkungen

- **Stand der Auslieferung.** Die erste Fassung (Commit `c31b272`) ist seit 2026-11-29 im Live-Studio (:8700) und auf GitHub. Die Nachbesserung aus Abschnitt 6 ist im Arbeitsverzeichnis und in isolierten
  Instanzen geprüft, aber **nicht ausgeliefert**. Zum Ausliefern: neues Modul `creative_studio_imagelocal.py` (steht in `cmd_install`), geänderte Module, neues Web-Bundle, Neustart; keine neue Migration.
  Zusätzliche Voraussetzung: NumPy (`python3-numpy`), `doctor` meldet es.
- Originale aus Uploads erscheinen im Versionsvergleich, nicht in der Bibliothek (die zeigt nur Bilder des Bilddienstes). Ergebnisse erscheinen dort.
- Ein beim Anhängen gewähltes, aber nie gesendetes Bild wird nach einem Neuladen der Seite nicht wieder in die Eingabe gesetzt (die Datei bleibt 48 Stunden gespeichert).
- Die Maske für ein beschnittenes Seitenverhältnis wird am Original gemalt. Liegt sie ganz im abgeschnittenen Rand, lehnt das Studio mit „Markiere zuerst die Fläche“ ab.
- Keine Anbindung eines Hochskalierers, eines Hintergrundentferners oder eines anweisungsfolgenden Editors. Das wäre die wirksamste Verbesserung für Entfernen/Ersetzen, aber ein neues Modell (nicht ungefragt installiert).
- **Bestehendes Rennen im Listenaufbau (nicht von mir behoben).** Die Chatliste zeigt den Ordnernamen nur, wenn die Ordnerliste vor den Zeilen eintrifft. Eine zusätzliche Anfrage beim Start
  verschob das Timing so, dass `creative-studio-lists.mjs` (Check 1) deterministisch scheiterte. Die Bearbeitungsoptionen werden deshalb erst beim ersten Fokus im Eingabefeld geladen.
  Die Ursache liegt im Listencode (`organizer.ts`: die Zeilen werden nicht neu gezeichnet, wenn die Ordner nachkommen) und kann sich bei langsamer Antwort auch ohne meine Änderung zeigen.
- **Folgen der echten Tests im Bilddienst:** 17 Testbilder (alle MOSS, ein Satz Fotos aus Test A/B/C, Wiederholungen und Prompt-Messreihen) liegen jetzt in der Galerie des Bilddienstes. Die Modellkonfiguration (`active_model: moss`) blieb unverändert.
  Es wurde nichts gelöscht.

## 6. Nachbesserung: lokale Änderungen statt Neugenerierung (Fehler „Becher“)

### 6.1 Der Fehler

Auftrag eines Nutzers: „Ändere ausschließlich den dunkelblauen Becher rechts auf dem Tisch in einen sonnengelben Becher. Alles andere soll möglichst unverändert bleiben. Kein Preset.“
Ergebnis in der ersten Auslieferung: MOSS SFT, `img2img`, 1024 × 576. Personen und Gesichter wurden sichtbar verändert, der Becher blieb dunkelblau, die Karte bot das Bild trotzdem als fertige
Variante an. **Der Test ist fehlgeschlagen.**

### 6.2 Nachgewiesene Ursache

Quelle: der gespeicherte Auftrag im Live-Studio (Tabelle `image_versions`, Eintrag `57235a76…`, Auftrag `091f6828…`) und der Code von `HEAD`. Jeder Punkt ist am Datensatz oder am Code belegt, nicht vermutet.

| Frage | Befund |
| --- | --- |
| 1. Wie wurde die Anweisung klassifiziert? | `operation: lighting`, `scope: variation`, `local_requested: false`, Hinweis `preserve_unguaranteed`. In `classify()` stand die Regel `LIGHT` (`licht\w*`, `schatten\w*`, `farb\w*`) vor jeder Prüfung auf einen benannten Gegenstand. Der Text enthielt „**Licht**reflexionen“, „**Schatten**“ und „**Farbe**“ (in „… an die neue Farbe an“). Es gab keinen Zweig für „Gegenstand umfärben“. Der Hinweis „rechts“ (`LOCAL_HINT`) wurde nur im allgemeinen Rückfall ausgewertet, den dieser Satz nie erreichte. |
| 2. Warum `img2img`? | `lighting` hat den Geltungsbereich `variation` (ganzes Bild, wenig ändern). Dafür verlangt `plan()` keine Maske und wählt `img2img`. |
| 3. Maske? | Nein. `mask_id` und `mask_share` sind leer, es wurde nichts übergeben und nichts nachgefragt. |
| 4. Tatsächlich ausgeführter Modus? | `img2img` mit MOSS SFT, Größe 1024 × 576 (1672 × 941 verkleinert um den Faktor 0,612), Seed 338947575, 50 Schritte, CFG 3, `euler`. Der Dienst bestätigte den Modus in seinem Eintrag. |
| 5. Welche Modellfähigkeiten waren geprüft? | Im Katalog: `modes: [text, img2img, inpaint]`, `verified_modes` dasselbe, `edit: {strength: 0.75}`. Das ist **keine** Fähigkeit „Anweisung ausführen“. `edit.strength` ist nur die Standardstärke der Rauschzugabe beim Start von `img2img`. |
| 6. Gibt es einen gültigen Edit-Nachweis? | Es gibt einen Beleg, aber er beweist etwas anderes: `scripts/verify-modes.py` führt **einen** `img2img`- und **einen** `inpaint`-Auftrag mit einem 512-px-Prüfbild aus und verlangt nur ein dekodierbares PNG in richtiger Größe. Der Beleg sagt „läuft und liefert ein Bild“, nicht „setzt eine Anweisung um“. In der Modellliste (`config/models.lock.json`) und im Katalog gibt es keinen anweisungsfolgenden Editor. |
| 7. Wie wurde die Stärke gewählt? | `_strength(moss, "lighting", preserve=True)` = 0,75 × 0,5 = **0,38**. Bei dieser Stärke wird das Bild zu rund 38 % neu aus Rauschen gezeichnet: genug, um Gesichter zu verändern, zu wenig, um eine Farbe an einem Gegenstand verlässlich zu ändern. Das Ergebnis passte zu keinem der beiden Ziele. |
| 8. Warum galt das Ergebnis als fertig? | Die Prüfungen waren nur technisch: Datei lesbar, Größe, nicht leer, Modus, Vorlage. „22 % der Fläche wurden deutlich verändert“ und „ohne Markierung kann das Modell auch Bereiche verändern“ standen als **Information**. Nichts prüfte, ob der Becher gelb ist, und nichts widersprach dem Satz „ausschließlich der Becher“. Ein Befund wurde nur bei einer Datei oder Größe, die nicht stimmte, zum Fehler. |

Die Karte bot außerdem **Stärker ändern** an, was nur noch mehr vom ganzen Bild neu gezeichnet hätte.

### 6.3 Was geändert wurde

1. **Absichtserkennung.** Ein benannter Teil des Bildes („den Becher“, „das T-Shirt“) macht die Änderung lokal, auch wenn Wörter wie Licht, Schatten oder Farbe im Satz stehen. Nur „das Bild“, „die
   Beleuchtung“, „die Tageszeit“, „der Stil“ sind global. Farbwörter (deutsch, englisch, `#rrggbb`, mit „dunkel/hell/kräftig …“) und die bisherige Farbe werden erkannt. Neu: `recolor`, `cutout`, `transform`.
2. **Vier Arten, vier Verfahren** (Auftrag, Punkt 2): lokale Farbkorrektur ohne Modell; `inpaint` mit Maske; `img2img` für Ganzes; deterministische Operationen (drehen, spiegeln, skalieren,
   zuschneiden, freistellen mit Markierung).
3. **Geschützte Bereiche werden geschützt.** Kein globales Neuzeichnen ohne ausdrückliche Erlaubnis: Fehlt die Markierung, fragt das Studio („Diese Änderung benötigt eine Bereichsauswahl …“), mit
   **Bereich markieren**, **Globale Neugenerierung ausdrücklich erlauben** und Abbrechen. Inpainting-Ergebnisse werden in Originalauflösung mit dem Original zusammengesetzt; außerhalb der Markierung gilt
   Pixelgleichheit, innerhalb gibt es nur einen weichen Rand nach innen.
4. **Maskenwerkzeug**: war schon vollständig (Pinsel, Radierer, Größe, Zoom, Verschieben, Rückgängig, Zurücksetzen, Vorschau, Tastatur, richtige Koordinaten). Neu: die Maske wird zusätzlich in
   Originalauflösung gespeichert. Eine automatische Objektauswahl gibt es nicht und wird nicht behauptet; es gibt keine geeignete lokale Technik auf diesem Rechner.
5. **Ehrliche Fähigkeiten.** `img2img` gilt nicht als Garantie für präzises Bearbeiten. Das Studio sagt bei jedem Modellergebnis: „Inhalt nicht automatisch geprüft“. Ein separates Edit-Modell oder ein Adapter wäre
   nötig, um Anweisungen verlässlich ohne Maske auszuführen. Es wurde nichts heruntergeladen und nichts als produktionsbereit erklärt, was nicht getestet ist.
6. **Qualitätssicherung in zwei Stufen** (technisch / inhaltlich), siehe [IMAGE_EDITING.md](IMAGE_EDITING.md#prüfungen-des-ergebnisses-technisch-und-inhaltlich). Pixel außerhalb der Markierung
   entscheiden jetzt über „fehlgeschlagen“.
7. **Oberfläche.** Karte mit Gewünschte Änderung, Originalbild, Bearbeiteter Bereich, Ergebnis, Vorher/Nachher; technische Details eingeklappt. Bei lokalen Änderungen kein „Stärker ändern“ und kein „neuer Seed“
   (dasselbe Eingabebild ergibt dasselbe Ergebnis), dafür **Andere Farbe**. Nach einer erlaubten globalen Neugenerierung steht die Warnung auf der Karte.

### 6.4 Tests dieses Auftrags

Automatisiert (`tests/creative-studio-imageedit.py`, Klassen `LocalOperations`, `Routing`, `LocalEditing`; `tests/creative-studio-imageedit.mjs`, Checks 29 bis 31):

| Test | Prüft | Ergebnis |
| --- | --- | --- |
| A Becher umfärben | richtiger Gegenstand, Zielfarbe gemessen, Form und Schatten (Rangkorrelation der Helligkeit), Personen und Lernordner pixelgleich, Pixel außerhalb der Maske identisch, kein Auftrag an den Bilddienst | bestanden (Python und Firefox) |
| B Kleidung umfärben | T-Shirt rot; Gesicht, Haare und Wand identisch | bestanden |
| C Gegenstand entfernen | `inpaint` aus dem verifizierten Modus, Ergebnis in Originalauflösung zusammengesetzt, außerhalb identisch, Inhalt „nicht geprüft“ | bestanden |
| D Globaler Stil | `img2img`, große Änderung erlaubt, „Inhalt nicht automatisch geprüft“ | bestanden |
| E Fehlende Maske | `needs: mask` für Umfärben, Entfernen, Ersetzen, „Becher größer“; nichts gespeichert, kein Auftrag; erst `scope: global` läuft, mit Warnung | bestanden |
| F Nicht unterstütztes Edit-Modell | alle Modi unverifiziert: 409 `no_verified_model`, nichts startet; lokale Änderungen laufen weiter, auch bei abgeschaltetem Bilddienst; ohne NumPy: ausdrückliche Absage statt Neugenerierung | bestanden |
| G Original und Versionen | Original byteweise unverändert, Versionsbaum (Variante 1, 2, 1.1), jede Version mit Anweisung, Auftrag, Bericht | bestanden |

Zusätzlich: Farbwörter, Farbe aus manueller Auswahl, „Andere Farbe“ auf derselben Markierung, Drehen/Spiegeln/Skalieren/Zuschneiden (Pixel exakt), Freistellen (Alpha-Kanal exakt), idempotente Wiederholung.

Ergebnisse: `tests/creative-studio-imageedit.py` 90 von 90, `tests/creative-studio-imageedit.mjs` 34 von 34 (mit axe).

### 6.5 Echte Läufe (echte Oberfläche, echter Bilddienst, echte GPU)

Isolierte Instanz aus dem Repo-Code vor dem echten Bilddienst. Eingabe für A, B, D, E: das Originalbild des Nutzers (1672 × 941, privat, bleibt auf diesem Rechner und liegt nur in `output/`, nicht im
Repository). C: öffentliches Beispielbild des Dienstes. Markierungen wurden im echten Maskeneditor mit der Maus gemalt. Ablage: `output/image-editing-acceptance/v2/<A–E>/` (Eingabe, Ergebnis, gespeicherte Maske,
Versionsdatensatz, Bildschirmfotos, `summary.json`, `pixel-report.json`). Die Pixelmessung stammt aus `tests/creative-studio-imageedit-pixels.py`, das keinen Studio-Code benutzt.

| | A Becher | B Pullover | C Fahrrad entfernen | D Aquarell | E ohne Markierung |
| --- | --- | --- | --- | --- | --- |
| Verfahren | lokal, `recolor` | lokal, `recolor` | MOSS `inpaint` | MOSS `img2img` | keines |
| Zielfarbe / Modell | `#ffcc00` aus „sonnengelb“, bisherige Farbe „dunkelblau“ | `#1e50dc` aus „blau“, bisherige „rot“ | MOSS SFT, Stärke 0,95 | MOSS SFT, Stärke 0,75 | – |
| Markierte Fläche | 1,7 % | 6,1 % | 6,7 % | – | – |
| Ausgabegröße | 1672 × 941 (wie Original) | 1672 × 941 | 832 × 576 (wie Original) | 1024 × 576 (Arbeitsgröße) | – |
| Pixel außerhalb der Maske, die abweichen | **0 von 1.546.937** | **0 von 1.477.821** | **0 von 447.156** | – | – |
| Abweichung in 10 px um die Maske | 0 | 0 | 0 | – | – |
| Markierte Fläche deutlich verändert | 82 % (Rest: Lichter und Schatten, die bewusst bleiben) | 88 % | 89 % | – | – |
| Farbton der veränderten Pixel (L\*a\*b\*) | 302° → 87° (Ziel Gelb: 87,5°) | 37° → 298° (Ziel Blau: 296°) | – | – | – |
| Reihenfolge der Helligkeit erhalten (Spearman) | 0,87 | 0,98 | – | – | – |
| Laufzeit | 0,9 s | 1,1 s | 63 s GPU | 67 s GPU | sofort |
| Bewertung des Studios | technisch bestanden, Inhalt **gemessen** (Farbton 2° vom Ziel) | technisch bestanden, Inhalt **gemessen** (4°) | technisch bestanden, Inhalt **nicht geprüft** | technisch bestanden, Inhalt **nicht geprüft** | Frage nach der Fläche, kein Auftrag, 21 Aufgaben vorher und nachher |

**Beurteilung der Bilder** (ich habe sie angesehen; das Studio kann es nicht):

- **A:** Der Becher ist sonnengelb mit erhaltener Form, erhaltenem Henkel, erhaltenen Glanzlichtern und Schatten. Gesichter, Personen, Lernordner und Hintergrund sind pixelgleich. Mit der ersten, zu dünnen Pinselführung
  blieben Streifen und der Rand blau: Eine Markierung, die den Becher nicht deckt, färbt ihn nicht ganz um. Das ist gewollt (nur Markiertes ändert sich), erfordert aber, den Gegenstand ganz zu übermalen.
- **B:** Der rote Pullover ist in der Markierung blau, mit Falten und Schatten. Gesicht, Haare, Faust, Hand, Tasse, Stuhl, Tisch und Hintergrund sind pixelgleich. Nicht markierte Stellen des Pullovers bleiben rot (Streifen
  zwischen den Pinselzügen). Der braune Stuhl am Rand der Markierung wurde nicht umgefärbt, obwohl sein Farbton dem dunklen Pullover ähnelt; ausschlaggebend war seine geringe Sättigung. Das ist eine Heuristik, kein Beweis.
- **C:** Das Fahrrad im Hintergrund ist weg, Mann und Vordergrund sind pixelgleich. Die Füllung ist unscharf und erfunden (verschwommene Pfosten, helle Fläche), wie schon im ersten Lauf. Die Qualität der Füllung ist offen.
- **D:** Das ganze Bild wurde zum Aquarell umgestaltet. Der Raum bleibt erkennbar, aber Personen, Kleidung, Tageszeit und Details sind verändert (aus Nacht wurde Tag, der rote Pullover wurde cremefarben). Bei einer
  globalen Stiländerung ist das zulässig; die Karte sagt, dass der Inhalt nicht geprüft ist und dass ohne Markierung auch Gleichbleibendes verändert sein kann.

### 6.6 Bekannte Grenzen dieser Nachbesserung

- Die Gegenstandserkennung in einer groben Markierung ist eine Farbheuristik. Ein Gegenstand, der dieselbe Farbe wie sein Nachbar in der Markierung hat (der dunkelblaue Becher vor dem dunkelblauen Pullover des
  Jungen), lässt sich nicht trennen: Beides wird umgefärbt. In den echten Läufen wurde deshalb sorgfältig markiert.
- Spiegelungen und sehr helle Glanzlichter werden getönt, nicht verändert. Mehrfarbige Gegenstände behalten Farben, die nicht zur gewählten Gruppe gehören.
- Zielfarben aus dem Text sind Näherungen (z. B. „sonnengelb“ = `#ffcc00`). Eine genauere Farbe wählt die Farbauswahl.
- Das Zusammensetzen von `inpaint` ändert nichts an der Qualität der Füllung. Ob die Anweisung bei Modellergebnissen erfüllt ist, entscheidet weiterhin der Mensch; das Studio zeigt nur, was messbar ist.
- Ein separates anweisungsfolgendes Bearbeitungsmodell wäre für Änderungen ohne Markierung nötig und ist nicht installiert (nicht ungefragt heruntergeladen).
- Barrierefreiheit: automatisierte axe-Prüfung ohne Befund (Fragedialoge, Karte, Vergleich, mobil, dunkel); ein manueller Screenreader-Test fehlt weiter.
- Nach dem Lauf liegen die Testbilder von C und D in der Galerie des Bilddienstes (zwei weitere MOSS-Bilder; `active_model` blieb `moss`). A, B und E erzeugten kein Bild im Bilddienst.
