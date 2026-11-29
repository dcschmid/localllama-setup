# Bilder im Chat bearbeiten

Du hängst ein Bild an, beschreibst die Änderung und siehst das Ergebnis im Chat. Das Studio wählt je nach Anweisung **eines von drei Verfahren**, und zwar nie still ein
anderes als das passende:

- **Lokale Bildverarbeitung ohne Bildmodell** (NumPy und Pillow): Farbe einer markierten Fläche ändern, Motiv freistellen (echter Alpha-Kanal), drehen, spiegeln, skalieren, zuschneiden.
  Das Ergebnis hat die Auflösung des Originals, jeder nicht markierte Pixel ist das Original.
- **`inpaint` im lokalen Bilddienst (Atelier)** mit Maske: Gegenstand entfernen, ersetzen, hinzufügen, Detail korrigieren. Das Ergebnis wird in voller Auflösung mit dem Original
  **zusammengesetzt**, sodass außerhalb der Markierung ebenfalls kein Pixel vom Original abweicht.
- **`img2img` im lokalen Bilddienst** für Änderungen am ganzen Bild: Stil, Tageszeit, Stimmung.

Es gibt keine zweite Bild-Engine und keinen Cloud-Dienst. Ein Preset ist freiwillig.

Abnahme mit echter GPU, Qualitätsgrenzen und offene Punkte: [IMAGE_EDITING_ACCEPTANCE.md](IMAGE_EDITING_ACCEPTANCE.md).

## Bedienung

1. **Bild anhängen**: Büroklammer im Eingabefeld, Datei hineinziehen oder ein Bild aus der Zwischenablage einfügen (PNG, JPEG, WebP).
   Das Bild erscheint als Vorschau über dem Textfeld und lässt sich mit dem X wieder entfernen.
2. **Änderung beschreiben**, zum Beispiel „Ändere nur die Beleuchtung zu Sonnenuntergang.“ oder „Verwandle dieses Bild in eine Anime-Illustration.“
   Der Stil („Kein Preset“) ist vorausgewählt. Ein Atelier-Stil oder ein Visual Profile (Graphic Novel, Low-Poly Concept Art …) ist nur eine Option.
3. **Senden**. Die Karte im Chat zeigt den echten Status (Wartet auf GPU, Bildmodell wird vorbereitet, Bild wird bearbeitet, Ergebnis wird geprüft)
   und danach Original, bearbeiteten Bereich und Ergebnis mit **Original ansehen · Vorher/Nachher · Erneut bearbeiten · Herunterladen**.
   Lokale Änderungen sind sofort fertig, weil kein Modell und keine GPU beteiligt sind.

Weitere Wege zur Vorlage: **Bild bearbeiten** unter jedem erzeugten Bild und in der Bildvorschau der Bibliothek, **Erneut bearbeiten** an jedem Ergebnis.
Eine kurze Folgenachricht direkt unter einem Ergebnis („etwas wärmer“, „entferne die Person rechts“) bearbeitet dieses Ergebnis, ohne dass du erneut etwas anhängst.
Dazu muss sie eine klare Bearbeitungsanweisung sein und darf keine andere Aufgabe (Geschichte, Artikel, Recherche) meinen.

### Was das Studio aus dem Text erkennt

Eine Änderung, die einem **benannten Teil des Bildes** gilt („den Becher“, „das T-Shirt“, „den Himmel“), ist lokal, auch wenn der Satz Wörter wie Licht, Schatten oder Farbe
enthält. Nur Änderungen am Ganzen („das Bild“, „die Beleuchtung“, „die Tageszeit“, „der Stil“) sind global.

| Anweisung | Verfahren | Ohne Markierung |
| --- | --- | --- |
| Farbe eines Gegenstands („Färbe das T-Shirt rot“, „den Becher in einen gelben“) | **lokale Farbkorrektur**, kein Bildmodell | **fragt nach einer Fläche** |
| Freistellen, „Hintergrund transparent“ | **lokale Freistellung** (RGBA-PNG), markiert wird das Motiv | fragt nach einer Fläche |
| Drehen, Spiegeln, Skalieren („auf 50 %“, „auf 400 Pixel Breite“), Zuschneiden („auf 16:9“, „auf die Markierung“) | **lokal**, Pixel werden nur verschoben oder neu berechnet | läuft sofort (Zuschneiden auf die Markierung braucht sie) |
| Entfernen, Ersetzen, Hinzufügen, Korrigieren, andere Änderung an einem benannten Teil | `inpaint` mit Maske, mit dem Original zusammengesetzt | **fragt nach einer Fläche** |
| Stil ändern („in eine Anime-Illustration“, „im Low-Poly-Stil“) | `img2img`, volle Modellstärke | läuft |
| Licht oder Farben des Ganzen („nur die Beleuchtung“, „wärmere Farben“, „zweite Variante“) | `img2img`, niedrigere Stärke | läuft |
| Fragen zum Bild („Was ist darauf zu sehen?“) | wird abgelehnt: kein Bilderkennungsmodell eingerichtet | nichts startet |

Eine lokale Änderung ohne markierte Fläche startet **nie** von selbst und weicht nie still auf eine Neugenerierung aus. Das Studio fragt: „Diese Änderung benötigt eine
Bereichsauswahl. Eine globale Neugenerierung könnte den Rest des Bildes verändern.“ Zur Wahl stehen **Bereich markieren**, **Globale Neugenerierung ausdrücklich erlauben**
(nur dort, wo ein Modell überhaupt etwas Sinnvolles tun kann, nicht beim Freistellen) und Abbrechen. Hast du die globale Neugenerierung erlaubt, steht auf der Karte, dass Personen und der übrige
Bildinhalt sich verändert haben können, und **Gezielt wiederholen: Fläche markieren** wiederholt denselben Text mit Markierung. „Stärker ändern“ gibt es dort nicht.

Nennt der Satz keine Farbe, die das Studio versteht, fragt es mit einer Farbauswahl nach. Die Zielfarbe kommt aus dem Satz („sonnengelb“, „dunkelrot“, „light blue“, `#ffcc00`) oder von dir.
Die bisherige Farbe („den **dunkelblauen** Becher“) hilft dem Studio, in einer groben Markierung den Gegenstand von Tisch und Wand zu unterscheiden.

### Fläche markieren

Pinsel, Radierer, Pinselgröße, Rückgängig und Wiederholen, **Markierung löschen** (rückgängig machbar), **Zurücksetzen**, Zoom (Knöpfe, Strg+Mausrad, `+`/`-`),
**Verschieben**, **Vorschau der Fläche** (Schwarz-Weiß-Maske) und die markierte Fläche in Prozent. Per Tastatur: Pfeiltasten bewegen den Pinsel,
Leertaste malt, Umschalt+Pfeil zieht eine Linie, Strg+Z macht rückgängig.

Die Maske wird auf dem ganzen Original gezeichnet (Vorschau höchstens 1024 px lange Seite) und vom Studio mit **demselben Zuschnitt** wie das Bild auf die Auftragsgröße
abgebildet. Für die lokalen Verfahren und das Zusammensetzen wird sie zusätzlich in der **Auflösung des Originals** gespeichert (`mask_full`). Der Test `test_the_mask_lands_on_the_same_picture_content` und der Browsertest 16 prüfen das für mehrere Seitenverhältnisse, mit Zoom und Verschiebung.

### Erweitert

Modell, Stärke, weicher Rand, Seed und eigener Prompt. Alles ist leer und automatisch, solange du nichts einträgst. Die Stärke wird nur gesendet, wenn das gewählte
Modell eine Stärke kennt. Nur Modelle mit lokal verifiziertem Bearbeitungsmodus sind wählbar. An jedem `img2img`-Ergebnis erlaubt **Stärker ändern** denselben Seed mit
+0,2 Stärke, damit du siehst, was die Einstellung bewirkt (Beispiel: [Abnahmebericht](IMAGE_EDITING_ACCEPTANCE.md#test-a--ohne-preset-beleuchtung)).

## Lokale Farbkorrektur und die anderen lokalen Verfahren

Modul `libexec/creative_studio_imagelocal.py`, ohne Modell, ohne GPU, ohne zusätzliche KI-Abhängigkeit (NumPy und Pillow). `doctor` meldet, ob beide da sind. Fehlen sie, lehnt das
Studio diese Änderungen mit Begründung ab und erzeugt **nicht** ersatzweise ein Bild neu.

**Farbe ändern.** Auf dem Original in voller Auflösung, nur in der Markierung:

1. Die markierten Pixel werden nach Farbe gruppiert (k-Means über a\*, b\* und etwas Helligkeit in CIE L\*a\*b\*). Gegenstand ist die Gruppe, die der Farbe aus dem Satz
   („dunkelblau“) am nächsten liegt, sonst die größte; Gruppen mit demselben Farbton (hell und dunkel schattiertes Rot) gehören dazu. Ein Stück Tisch, Wand oder Stuhl in einer groben Markierung
   bekommt ein Gewicht nahe 0, ein farbloser Glanz, der mitten im Gegenstand liegt, ein Gewicht 1.
2. Helligkeit und Schatten bleiben: Die neue Helligkeit folgt der alten (als Verhältnis zur Mitte des Gegenstands, bei großen Sprüngen abgeschwächt, mit weicher Schulter statt Abschneiden der Lichter).
   Farbton und Sättigung kommen von der Zielfarbe, in tiefen Schatten und hellsten Lichtern zurückgenommen und auf den sRGB-Bereich begrenzt.
3. **Zusammensetzen:** `Ergebnis = Original·(1−α) + Neu·α`. α ist 0 außerhalb der Markierung und fällt nur **innerhalb** der Markierung über den „weichen Rand“ (3 px) vom Rand aus auf 0.
   Jeder nicht markierte Pixel bleibt damit Byte für Byte erhalten.
4. **Messung vom fertigen Bild, nicht vom Code:** Auflösung, nicht markierte Pixel (0 Abweichungen), Anteil der in der Markierung veränderten Pixel und der mittlere Farbton der veränderten
   Pixel gegen den Wunschfarbton (Abweichung in Grad). Nur dieses Verfahren kann deshalb „Inhalt gemessen“ sagen.

Grenzen: Ein Gegenstand von derselben Farbe wie sein Nachbar in der Markierung (dunkelblauer Becher vor einem dunkelblauen Pullover) lässt sich nicht trennen; markiere genauer.
Mehrfarbige Gegenstände (ein Pullover mit Aufdruck) behalten die nicht gruppierten Farben. Spiegelnde Flächen ändern ihre Farbe, nicht ihre Spiegelung. Der Weg ersetzt kein Retuschieren von Hand.

**Freistellen:** Das Motiv bleibt (markiert), alles andere wird transparent. Die Farben der behaltenen Pixel sind unverändert, nur der Alpha-Kanal entsteht, mit weichem Rand nach innen.
Es gibt keine automatische Objekterkennung; das Motiv wird markiert. **Drehen** (90°, 180°, 270°), **Spiegeln**, **Skalieren** (Prozent, eine Seite, Breite × Höhe), **Zuschneiden** (Seitenverhältnis oder
Markierung): Pixel werden nur verschoben oder neu berechnet; bei Drehen und Spiegeln misst die Prüfung, dass die Pixelsummen gleich sind.

**Inpainting wird mit dem Original zusammengesetzt.** Der Bilddienst bearbeitet eine verkleinerte, eventuell zugeschnittene Arbeitskopie. Das Studio setzt sein Ergebnis danach in die Originalauflösung
ein (gleiche Weichzeichnung nach innen, außerhalb der Markierung Originalpixel). Hat der Dienst außerhalb der Markierung etwas verändert, steht das als Hinweis auf der Karte („wurden beim
Zusammensetzen durch die Originalpixel ersetzt“). Das Rohergebnis des Dienstes bleibt über **Rohergebnis des Bilddienstes öffnen** erreichbar.

## Was das Studio vom Bilddienst benutzt

Nur die vorhandene Studio-API des Bilddienstes, ohne Änderung an dessen Repository:

| Zweck | Aufruf |
| --- | --- |
| Katalog, installierte Modelle, `verified_modes`, freigegebene Größen, Stil-Presets, Rezepte | `GET /studio/api/catalog` |
| Arbeitskopie und Maske hochladen | `POST /studio/api/uploads` (der Dienst prüft sie erneut) |
| Auftrag mit `mode`, `image_id`, `mask_id`, `strength`, `feather`, `preset` | `POST /studio/api/jobs` mit `Idempotency-Key` |
| Status, Abbruch, Ergebnis, Metadaten | `GET /studio/api/jobs/<id>`, `POST …/cancel`, `GET /studio/api/files/<id>`, `GET /studio/api/gallery/<id>` |

Die Auftragswarteschlange, das GPU-Scheduling mit llama.cpp (`gpu_free`), der Idempotency-Key, die Wiederaufnahme nach Neustarts und die Bildbibliothek des
Studios werden unverändert mitbenutzt. `/v1/images/generations` wird nicht verwendet.

**Freischaltung.** Ein Modus gilt nur dann, wenn das Modell installiert ist, der Modus im Katalog steht **und** `verified_modes` ihn für die genauen lokalen
Dateien enthält (Beleg `verification.json` des Dienstes, erzeugt von `scripts/verify-modes.py`). Das Studio schaltet nichts frei, startet keine Verifikation und ändert
keine Modellkonfiguration. Fehlt ein Beleg, kommt eine begründete Ablehnung (`no_verified_model`, `model_mode_unverified`, `preset_model_unverified`) und es startet nichts.
Ein Preset wird nie als bearbeitungsfähig behauptet: Der Katalog (`GET /api/images/edit-options`) nennt je Preset die Modi, für die sein Modell verifiziert ist.
Hinweis: Der Beleg bedeutet „ein Testauftrag lieferte ein dekodierbares PNG in richtiger Größe“, nicht „gute Bildqualität“.

**Modellwahl** in dieser Reihenfolge: dein Modell, das Modell des gewählten Profils, der genannte Look (Anime → Anima, Pixel → FLUX.2-klein, Low-Poly/Foto/Comic → MOSS),
das Modell, das die Vorlage erzeugt hat, das bereits geladene (kein Modellwechsel), dann eine feste Reihenfolge. Die Karte nennt Modell und Grund.

**Größe.** Das Seitenverhältnis bleibt erhalten. Gewählt wird die größte freigegebene Größe (Vielfache von 64, höchstens 1024 oder eine für das Modell
verifizierte Größe) mit höchstens 2 % Abweichung. Passt keine Größe, wird mittig beschnitten und die Karte nennt den Anteil. Das Ergebnis ist deshalb höchstens so groß
wie die freigegebenen Modellgrößen, nicht so groß wie ein sehr großes Original. Das Original wird nie verändert.

## Originale und Versionen

Jedes hochgeladene Bild liegt privat in `~/.local/share/creative-studio/chat-images/<id>.png` (Modus 0600, Verzeichnis 0700) und in der Tabelle `image_files`.
Jede Bearbeitung ist ein eigener Eintrag in `image_versions`:

- Baum: Original → Variante 1 → Variante 1.1; mehrere Varianten desselben Elterneintrags bleiben nebeneinander (Original, Variante 1, Variante 2, Variante 1.1 …).
- Gespeichert: Eltern, Originalbild (`root_id`), Anweisung, Preset, **tatsächlich verwendetes Modell**, Modus, Größe, Seed, Schritte, CFG, Sampler, Stärke, weicher Rand,
  Prompt, Negativ-Prompt, Maske, Auftrags-ID, Bild-ID im Bilddienst, Prüfungen, Laufzeit, Erstellungszeit.
- Fehlgeschlagene oder abgebrochene Versuche bleiben sichtbar („Versuch“), bekommen aber keine Variantennummer. Frühere Ergebnisse bleiben unberührt.
- Die Ergebnisbilder liegen im Archiv des Bilddienstes und damit in der Bibliothek. Der **Vergleich** zeigt zwei Versionen nebeneinander oder als Schieberegler, mit
  Auswahl, Vergrößern, Download je Version, **Weiter bearbeiten** und **Zum Original zurückkehren**.

## Status und Fehlerverhalten

Die Bearbeitung ist ein Bildauftrag des gemeinsamen Statussystems (`/api/tasks`, Aufgabenchip, Karte im Chat): Warten auf GPU, Vorbereitung, Bearbeitung mit der vom Dienst
gemeldeten Fortschrittsangabe, **Prüfung** (eigener Zustand `validating`), Abschluss, Laufzeit und letzte gespeicherte Änderung. Prozentwerte gibt es nur, wenn der Dienst sie liefert.

| Fall | Verhalten |
| --- | --- |
| Bilddienst nicht erreichbar beim Senden | Fehlermeldung, Text und Bild bleiben, nichts wird angelegt |
| Dienst fällt nach dem Einreihen aus | Auftrag wartet („Bilddienst nicht erreichbar“) und läuft später weiter |
| GPU belegt | Wartezustand `gpu_occupied`; Wiederholungen mit Wartezeit, bis frei |
| Client-Timeout, Doppelklick, erneutes Senden | gleiche Anfrage-ID, ein Auftrag (`Idempotency-Key`); andere Daten mit derselben ID: 409 |
| Neustart des Studios während des Auftrags | Auftrag läuft weiter und wird einmal abgeschlossen |
| Neustart des Bilddienstes während des Auftrags | Version „fehlgeschlagen“, der Auftrag wird **nicht** wiederholt, **Mit neuem Seed erneut versuchen** |

## Prüfungen des Ergebnisses: technisch und inhaltlich

Jede Karte trennt zwei Dinge, die nicht verwechselt werden dürfen:

- **Technisch geprüft** (bestanden, mit Hinweisen, nicht bestanden): Datei lesbar, Auflösung, nicht (fast) einfarbig, Bearbeitungsmodus, Vorlage und Maske laut Eintrag des Dienstes, bei Maske **Pixel
  außerhalb der Markierung unverändert**. Datei, Größe, Einfarbigkeit, Modus, Vorlage und Pixel außerhalb der Markierung entscheiden über „fehlgeschlagen“ (die Version wird nicht als Ergebnis übernommen),
  alle anderen Befunde sind Hinweise.
- **Inhalt**: Hat die Änderung getan, was der Text wollte? **Gemessen** wird das nur bei den lokalen Verfahren (Wunschfarbton erreicht, Alpha-Kanal wie die Markierung, Größe wie verlangt). Bei jedem
  Modellergebnis (`img2img`, `inpaint`) steht **„Inhalt nicht automatisch geprüft: Ob die Änderung zum Auftrag passt, kannst nur du beurteilen“**. Ein erzeugtes PNG beweist nicht, dass die
  Anweisung erfüllt wurde, und das Studio behauptet es nicht. Die Bewertung steht in der Version (`validation`) und in der Karte.

Es gibt keine Prüfung von Anatomie, Gesichtern, Händen oder Bildqualität; die Karte sagt das, und bei „Korrigiere die Hände“ steht der Hinweis ausdrücklich dabei. Lief eine lokal gemeinte Änderung auf deinen
ausdrücklichen Wunsch als globale Neugenerierung, ist das ein eigener Hinweis („Personen und der übrige Bildinhalt können sich verändert haben“).

## Sicherheit und Datenschutz

- Dateityp aus dem Inhalt (PNG, JPEG, WebP, auch Kamera-JPEG mit Zusatzbild), nicht aus Name oder MIME-Angabe. SVG, GIF, BMP, HTML, abgeschnittene Dateien und animierte Bilder werden abgelehnt.
- Grenzen: 12 MB (`CREATIVE_STUDIO_IMAGE_MAX_MB`), 16 Megapixel, mindestens 64 px je Seite. Dekompressionsbomben werden vor dem Dekodieren abgewiesen.
- EXIF-Ausrichtung wird angewendet, **alle** Metadaten (EXIF, GPS, ICC, Textchunks) werden entfernt, Transparenz wird auf Weiß gelegt (Hinweis im Chat).
- Dateinamen sind nur Beschriftung und nie Teil eines Pfads. Die API nimmt ausschließlich 32-stellige IDs, keine Pfade. Dateien gehören zu einem registrierten Eintrag.
- Gleiche Herkunftsprüfung wie alle POST-Routen (fremde `Origin` → 403), nur Loopback. Bilder gehen nur an den lokalen Bilddienst.
- Nicht verwendete Uploads (nie gesendet) werden nach 48 Stunden entfernt. Verwendete Dateien bleiben; sie liegen im Backup-Verzeichnis (`backup`/`restore`).
- Voraussetzung: Pillow (`python3-pillow`), das auch der Bilddienst braucht. Fehlt es, meldet `edit-options` die Funktion als nicht verfügbar; der Rest des Studios läuft weiter.

## API des Studios

| Route | Zweck |
| --- | --- |
| `POST /api/chat-images` `{data, name}` | Bild prüfen, bereinigen und privat speichern |
| `POST /api/chat-images/from` `{atelier_image_id}` oder `{version_id}` | Erzeugtes Bild oder Ergebnis als Vorlage übernehmen |
| `GET /api/chat-images/<id>/file` | gespeichertes Bild oder gespeicherte Maske (Original­auflösung) |
| `GET /api/images/edit-options` | Fähigkeiten jetzt: Modelle, verifizierte Modi, Presets, Grenzen |
| `POST /api/images/edit` | Bearbeitung starten (`session_id`, `request_id`, `text`, `source`, optional `preset`, `mask`, `scope`, `advanced`, `retry_of`) |
| `GET /api/sessions/<id>/image-versions` | alle Versionen des Chats mit Live-Status |

Antwort von `POST /api/images/edit`: Auftrag (202), lokale Änderung (200, sofort fertig, `status: completed`), `needs: "mask"` oder `needs: "color"` (200, nichts gespeichert; `purpose`
sagt wofür: `recolor`, `keep`, `crop`, `remove` …), `refused` (200, Begründung als Chatnachricht) oder ein Fehlercode. `advanced.color` (`#rrggbb`) liefert die Zielfarbe, `scope: "global"` erlaubt die
globale Neugenerierung ausdrücklich.

## Tests

```bash
python3 tests/creative-studio-imageedit.py                              # 90: Einheit + Integration (echter Server, Atelier-Stellvertreter)
python3 tests/creative-studio-imageedit.py --serve-fixture 18740        # Studio :18740, Steuerung :18741
NODE_PATH=<playwright> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18740 node tests/creative-studio-imageedit.mjs   # 34 Firefox-Prüfungen
NODE_PATH=<playwright> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:8794 PRIVATE_INPUT=<Foto> node tests/creative-studio-imageedit-real.mjs A|B|C|D|E   # echter Lauf
python3 tests/creative-studio-imageedit-pixels.py output/image-editing-acceptance/<Lauf>/A   # unabhängige Pixelmessung
```

`tests/creative_studio_atelier_fake.py` bildet die echte Studio-API des Bilddienstes nach (Uploads, verifizierte Modi, Maskenregeln, Idempotency-Key, Inpaint-Compositing).
Er behauptet nichts über Bildqualität. Die echten Läufe stehen im Abnahmebericht. `creative-studio-imageedit-pixels.py` benutzt keinen Code des Studios.
