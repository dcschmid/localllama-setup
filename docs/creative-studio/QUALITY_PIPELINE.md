# Human-Writing-Qualitätspipeline

Eine gemeinsame Komponente prüft und korrigiert Schreibergebnisse auf Deutsch und Englisch:
`libexec/creative_studio_quality.py`. Sie hat keine Kenntnis von einzelnen Themen, Namen oder Texten.
Die Regeln stammen aus dem Human-Writing-Skill und aus der Textart.

```
Generate (Aufrufer) → Audit → Verify → Auto-Fix → Recheck → Finalize
```

Die Pipeline schreibt nie neu. Sie korrigiert bestätigte Befunde mit exakten, validierten Span-Änderungen,
lässt gute Abschnitte unberührt und beendet sich nach höchstens zwei Korrekturdurchläufen.

## Wer sie aufruft

| Workflow | Aufruf |
| --- | --- |
| Inhaltsaufträge (Steckbrief, Beschreibung, Website-Text, Dokumentation, Dialog …) | Schritt `review` des `chat_task`, Profil aus dem Inhaltstyp |
| Einmalige Geschichten im Chat | Schritt `review`, Profil `story` |
| Vorhandene Texte | `POST /api/documents/<id>/quality` mit `mode` `audit` oder `fix` |

`quality_run()` im Server ist der eine Einstiegspunkt. Die Story-Produktion und die recherchierte Artikelproduktion
besitzen eigene, ältere Prüfstufen für Kanon, Kontinuität und Belege. Sie nutzen denselben Skill und denselben Patch-Validator
(`creative_studio_correction`), aber noch nicht diese Pipeline. Normale Unterhaltungen laufen nie durch sie.

## Ablauf

1. **Audit.** Vier Quellen, immer zusammen, in Fenstern von wenigen Absätzen:
   - die deterministischen Regeln des Skills (`hw_rules`): Floskeln, Werbesprache, Füllwörter, Wiederholungen,
   - mechanisch beweisbare Reparaturen (`fiction_audit.local_quality`) und die deutsche Orthografie (`editorial_orthography`),
   - ein **Korrekturlauf**: Das Modell gibt die Passage mit berichtigten objektiven Fehlern zurück. Jede wortweise Änderung wird
     ein verankerter Befund mit exakter Ersetzung. Benachbarte Änderungen bilden eine Reparatur. Eine Fassung, die mehr als
     umgeschrieben statt korrigiert ist, wird verworfen (`proofread_rewrote_too_much`),
   - ein **Sprachaudit** mit Satz-für-Satz-Checkliste (Rechtschreibung, Kongruenz, Zeit, Artikel und Kasus, Zeichensetzung,
     wörtliche Übersetzungen, Anglizismen) für alles, was keine einfache Ersetzung hat. Die Selbsteinschätzung „optional“ gilt
     nicht für Grammatik- und Zeichensetzungsmeldungen mit exakter Ersetzung: Darüber entscheidet die Verifikation.
2. **Verify.** Regeltreffer gelten durch ihre Regel als bestätigt. Alles andere wird unabhängig geprüft:
   - Befunde mit exakter Ersetzung durch einen **blinden Vergleich**: Das Modell sieht den Satz vorher und nachher als A und B,
     in wechselnder Reihenfolge, und nennt A, B, „beide“ oder „keine“. Bestätigt ist nur die eindeutige Wahl der neuen Fassung.
     Höchstens 24 Vergleiche je Prüfung, der Rest wird als `verification_budget` ausgewiesen.
   - Befunde ohne Ersetzung in zwei Runden: eine prüft, ob der Fehler echt ist, eine verteidigt das Original. Beide müssen bestätigen.
3. **Fix.** Nur bestätigte Befunde, die ein Profil automatisch korrigiert. Exakte Ersetzungen aus Korrekturlauf und Audit werden
   direkt angewendet. Für die übrigen liefert das Modell den ganzen Satz als exakte Änderung. Mechanische Reparaturen gelten ohne Modell.
4. **Recheck.** Die korrigierte Fassung wird erneut geprüft und nur übernommen, wenn sie
   Struktur, Zitate, Zahlen und Namen erhalten hat, die Längenvorgabe einhält, keine beschädigten Satznähte hat,
   mindestens einen bestätigten Befund behebt und keinen neuen erzeugt.
5. **Finalize.** Die Endfassung wird als neue Dokumentversion gespeichert. Die Vorversion bleibt erreichbar.

### Laufzeit

Alle Rollen nutzen einen Router-Alias und einen Schreibmodus. So bleibt der rund 4000 Token lange Systemprompt zwischengespeichert:
Der erste Aufruf je Sprache dauert auf der Testhardware etwa 50 s, jeder weitere 2 bis 5 s. Ein kurzer Text braucht damit
etwa 10 s (ohne Befunde, Prompt im Cache) bis 100 s (mit Korrekturen und Nachprüfung).

## Sprachen

`de-DE` und `en-US` sind Standard. Eine ausdrücklich genannte Variante (`de-AT`, `de-CH`, `en-GB`, `en-CA`, `en-AU`)
wird dem Audit mitgegeben, damit regionale Schreibweisen nicht als Fehler gelten. Eine unbekannte Variante fällt auf den Standard zurück.
Eine nicht unterstützte Sprache bricht mit `quality_language_unsupported` ab.

## Textarten

Das Profil entscheidet, was als Fehler zählt und wie streng Änderungen sind.

Objektive Fehler (Rechtschreibung, Grammatik, Zeichensetzung, mechanische Wiederholung) werden in jedem Profil korrigiert, sobald der
Verifizierer sie bestätigt. Das Profil bestimmt zusätzlich, welche Regeltreffer des Skills automatisch angewendet werden,
ob Idiomatik und Anglizismen korrigiert werden und wie streng der Änderungsvertrag ist.

| Profil | Beispiele | Zusätzlich automatisch | Idiomatik | Vertrag |
| --- | --- | --- | --- | --- |
| `story` | Geschichte, Kapitel, Gedicht | Füllfloskeln | nein, Stimme und Fragmente bleiben | allgemein |
| `dialogue` | Dialog, Spieltext, Quest | nichts | nein, Umgangssprache und Dialekt sind gewollt | allgemein |
| `article`, `essay` | Artikel, Musikartikel, Dossier, Essay | KI-Floskeln (Essay auch Übergangsfloskeln) | ja | streng: jede Behauptung, Zahl und jeder Name bleibt |
| `technical` | Dokumentation, README, Tutorial | KI-Floskeln | nein, Terminologie bleibt | streng, Befehle, Versionen und Bezeichner bleiben |
| `blog` | Blogbeitrag, Devlog | KI-Floskeln, Übergangsfloskeln | ja, persönliche Stimme bleibt | allgemein |
| `marketing` | Website, Produkttext, Ankündigung | KI-Floskeln, Übergangsfloskeln | ja, leere Superlative werden konkret | allgemein |
| `general` | alles andere | KI-Floskeln, Übergangsfloskeln | ja | allgemein |

"Allgemein" ist der eigene Vertrag der Pipeline, "streng" der Patch-Vertrag des Studios (siehe unten).

## Format- und Faktentreue

Gesperrt für jede Korrektur: Markdown-Struktur, Codeblöcke und Inline-Code, Links und Bildpfade, Frontmatter, Zitate, Zahlen
und Datumsangaben, die vom Aufrufer benannten Begriffe (zum Beispiel das Thema eines Auftrags).
In Sachtexten und technischen Texten gilt zusätzlich der strenge Patch-Vertrag. In allgemeinen Texten unterscheidet der
eigene Vertrag Namen von deutschen Substantiven, erlaubt Beugungsformen und lehnt geänderte Zahlen, erfundene Namen,
überlange Ersetzungen und überlappende Änderungen ab.

Ein Satz wird nur als Ganzes ersetzt oder gelöscht. Teilsatz-Änderungen, die ein Fragment, ein kleingeschriebenes Satzende
oder ein doppeltes Leerzeichen hinterlassen würden, lehnt die Nahtprüfung ab.

## Nachweis

Jeder Lauf liefert ein Receipt (`result.quality` im Auftrag, Antwort von `/quality`). Es nennt:

- Pipeline-Version, Sprachvariante, Profil,
- geladene Skills mit Version und SHA-256 der Regeldateien, SHA-256 des Regelskripts,
- ob das Sprachaudit abgeschlossen wurde, welche Modelle antworteten, wie viele Aufrufe, und jede Einschränkung (`limits`),
- jeden Befund mit Quelle, Kategorie, Status und Begründung, auch den Grund, warum er nicht angewendet wurde,
- je Durchlauf die angewendeten und abgelehnten Änderungen mit Fehlercode, ob das Ergebnis akzeptiert wurde und das Recheck-Ergebnis,
- SHA-256 der Vor- und der Endfassung. Die Versionsnotiz des Dokuments trägt die ersten 12 Zeichen.

„Korrigiert“ und „offen“ werden an der Endfassung gemessen: Ein Befund gilt nur dann als korrigiert, wenn seine Textstelle
verschwunden ist, und bleibt offen, solange sie im Text steht, auch wenn der Recheck ihn nicht erneut meldet.
Fällt das Modell aus, meldet das Receipt `audit.completed: false` mit dem Grund. Es wird kein Audit behauptet.

## Grenzen

- Die Pipeline findet nur, was die Regeln des Skills und das lokale Modell erkennen. Das Modell übersieht Fehler,
  und zwei Läufe über denselben Text können verschiedene Befunde liefern. Ein Lauf ohne Befund beweist keinen fehlerfreien Text.
- Gemessen mit dem lokalen 26B-Modell (RTX 5070, 8 GB): Eine reine Fehlerliste als JSON fand etwa 3 von 8 eingebauten Fehlern,
  der Korrekturlauf etwa 7 von 8. Der blinde Vergleich entschied 13 von 14 Fällen richtig (alle 8 echten Fehler bestätigt,
  5 von 6 korrekten Sätzen belassen; der Fehltreffer, eine Großschreibung in einem Eigennamen, wird vom Namensschutz abgefangen).
  Das sind kleine Stichproben, keine Garantie.
- Bekannte Lücke: Ein einzelnes falsches Verbende in einem langen Satz („Sie gingen … und blieb …“) übersieht das Modell auch mit dem Korrekturlauf. Der Audit findet die Stelle dann mitunter, begründet sie aber falsch und liefert keine Ersetzung, sodass die Prüfrunden sie nicht bestätigen können. Solche Fälle bleiben als unbestätigter Hinweis im Receipt oder fehlen ganz. „wegen dem“ gilt dem Modell als umgangssprachlich vertretbar und bleibt ein Hinweis.
- Faktische Richtigkeit prüft sie nicht. Das tut die Belegprüfung der Artikelproduktion.
- Stilentscheidungen (Rhythmus, Satzbau-Muster) werden gemeldet, aber nicht automatisch geändert.

## Englische Redaktionsprüfung (seit Pipeline 2, Skill 1.4.0)

Die Pipeline ist weiterhin eine Komponente: `libexec/creative_studio_quality.py` im Studio und der Skill `human-writing` im zentralen Repository
`~/dev/github/skillset`. Der Skill liefert alle Regeln und Messungen (`hw_rules`, `hw_repetition`, `hw_fidelity`, `hw_variant`, `hw_report`), das Studio ruft sie
über `load_tools()` auf. Es gibt keine zweite Implementierung.

```
Original → Audit → gezielte Korrektur → Gegenprüfung → Bericht
```

**Original bleibt Original.** Das Studio speichert den erzeugten Text als Dokumentversion; die korrigierte Fassung wird eine neue Version mit Notiz
(`Human Writing …, sha256 …`). Das Receipt (`result.quality`) trägt SHA-256 von Vor- und Endfassung, alle Befunde, jeden Durchlauf, die Gegenprüfung und das Modell.
Im Chat öffnen „Original ansehen“ und „Unterschiede“ (Wortvergleich) die beiden Fassungen. Zurückgehen geht über die Versionen des Dokuments.

### Was zusätzlich geprüft wird (Englisch)

| Bereich | Mittel | Wirkung |
|---|---|---|
| KI-typische Muster | Regelregister mit Dichte- und Kontextlogik: Eröffnungsfloskeln, leere Schlüsse, Kontrastgerüste, Übergangsleim, Werbesprache, gestapelte Verstärker, selbstbeantwortete Fragen, erbauliche Schlusssätze, Standardgefühle („heart pounded“, „shiver ran down“), Gedankenstrich-Dichte | Befund mit Stelle, Begründung, Schweregrad; automatisch korrigiert nur, was das Profil erlaubt |
| Natürliches Englisch | Korrekturlauf des Modells, Sprachaudit mit blindem Vergleich, mechanische Reparaturen | exakte Satz- oder Spanänderungen, jede wird gegengeprüft |
| Spielart | `hw_variant`: amerikanische und britische Schreibweisen aus Paaren, die nur in einer Variante richtig sind (`grey`, `check`, `program` zählen nie) | gemischte Schreibweise wird mechanisch auf die vorherrschende Variante gebracht, wörtliche Rede bleibt |
| Wiederholung | `hw_repetition`: gleiche Zeilen in Folge, kreisende Blöcke, identische Absätze, Sechs-Wort-Wiederholung, Kompression, kein neuer Wortschatz im letzten Drittel | Urteil `clean`, `refrain`, `repetitive` oder `collapse` mit Beleg; ein Kehrreim ist kein Fehler |
| Inhaltstreue der Korrektur | `hw_fidelity`: Zahlen, Namen, wörtliche Rede, Wortschatz, Reihenfolge der Punkte, Wiederholung, Länge | eine Korrektur mit hartem Fehler wird verworfen, das Original bleibt; „verbessert“ gilt nur, wenn das gewichtete Musterergebnis fiel oder ein Wiederholungsproblem verschwand |

**Länge:** „about the same length“ heißt Ziel 10 %. Eine Abweichung darüber ist eine Warnung (Füllwörter zu streichen verkürzt einen Text), über 25 % wird die
Korrektur abgelehnt. Innerhalb der Pipeline sind Satzkorrekturen durch ihr eigenes Änderungsbudget begrenzt.

### Textarten

Die Profile aus der Tabelle oben gelten für Englisch unverändert; `references/editorial-profiles-en.md` im Skill liefert dem Audit die Prüfpunkte je Art
(Erzähltext, lange Prosa, NPC-Dialog und Game Narrative, Artikel und Devlog, Website-Texte, Rewrite-Aufträge). Erzähltext und Dialog ändern nichts am Stil: Rhythmus,
Fragmente, Kehrreime und Dialekt bleiben, wörtliche Rede ist geschützt. Artikel und Essays nutzen den strengen Patch-Vertrag: Jede Behauptung bleibt, deshalb
werden Floskelsätze mit Aussage dort gemeldet und nicht umgeschrieben. Blog, Devlog und allgemeine Texte erlauben das Umschreiben eines Floskelsatzes,
sofern Zahlen, Namen und Zitate gleich bleiben. Die Pipeline erfindet nie Erfahrungen, Messwerte, Quellen oder Zitate; fehlt ein Beleg, steht der Befund im Bericht.

### Wiederholungsschutz (Generation Collapse)

* Der Chat-Stream, die Schreibaufträge und die Modellvergleiche prüfen die Ausgabe laufend (`hw_repetition.live`, alle paar hundert Zeichen). Eine Schleife wird
  abgebrochen, statt das ganze Ausgabebudget zu füllen; der Text bis dahin bleibt gespeichert (Chat: `meta.generation_collapse`).
* **Schreibaufträge** (Geschichte, Kapitel, Artikel): ein ruhiger zweiter Versuch (höhere Wiederholungsstrafe, anderer Seed); kollabiert auch er, scheitert der Auftrag mit
  `generation_collapse` und die Ursache steht im GPU-Protokoll (`gpu_log`, Ereignis `generation_collapse`). Keine weiteren Versuche.
* **Modellvergleich:** kein zweiter Versuch, nie unbemerkt. Der Lauf ist `failed` mit `generation_collapse`, der Text bleibt als Original, die Diagnose (Grund, Beleg, brauchbare
  Wörter vor der Schleife) steht in den Messwerten. Er zählt nicht als Ergebnis.
* **Qualitätsprüfung:** ein kollabierter Text wird nicht bearbeitet und kostet keinen Modellaufruf; das Receipt hat `status: generation_failed`.
* Code in Markdown-Blöcken und Szenentrenner (`***`) zählen nicht als Wiederholung.

### Ergebnisse der echten Läufe (2026-11-29)

`tests/creative-studio-editorial-real.py` schickt 15 Texte durch den echten Endpunkt (isolierte Studio-Instanz, echter Router, ein Modell geladen, 256K-Kontext): die sechs Test-E-Fassungen
(Original und die Ausgaben der fünf Modelle), eine Kurzgeschichte, eine Romanpassage, NPC-Dialog, Dark Fantasy, einen Devlog voller Floskeln, einen technischen Artikel mit Code, einen guten Devlog,
eine gute Geschichte und den kollabierten Gemory-Text aus Test C. Beurteilt wird mit `hw_fidelity` und `hw_repetition`, nicht mit der Meinung des Modells. Rohdaten:
`docs/results/editorial-quality/human-audit.json` und `research-code.json` (Text vorher und nachher, Receipt, Befunde).

| | Prüfer `human-audit` (Gemory) | Prüfer `research-code` (HauhauCS) |
|---|---|---|
| Kriterien erfüllt | 15 von 15 | 15 von 15 |
| Gesamtdauer | 36 Min. | 41 Min. |
| Musterlast der sechs Test-E-Texte (Summe vorher → nachher) | 99 → 24 | 99 → 47 |
| Kollabierter Text | erkannt, kein Modellaufruf (2,7 s), unverändert | ebenso |
| Erzähltext, Dialog, Dark Fantasy | unverändert (0 bestätigte Korrekturen) | Kurzgeschichte: 2 Korrekturen, Wortzahl 2086 → 2084, wörtliche Rede unverändert |
| Bereits guter Text | unverändert | unverändert (der Devlog bekam 6 Befunde, keiner bestätigt, keiner angewendet) |
| Technischer Artikel | 7 bestätigt, keine anwendbare Änderung (strenger Patch-Vertrag), Code unverändert | 4 Korrekturen, −8 % Länge, Codeblock unverändert |
| Devlog mit Floskeln | 14 → 2, Länge −3 % | 14 → 2, Länge −6 % |

* **Test E:** Die Korrektur streicht Füllwörter, deshalb werden die Texte kürzer (−15 % bis −24 %, in `human-audit`). Das ist eine Warnung („about the same length“ heißt Ziel 10 %), kein Fehler.
  Zwei zweite Durchläufe (HauhauCS-Text und Orion-Text) wurden wegen `fidelity_length` abgelehnt: Das Budget gilt für beide Durchläufe zusammen und gegen den Originaltext. Vorher hatte
  Orion in zwei Durchläufen 44 % gekürzt.
* **Verworfene Korrekturen:** `research-code` hat bei Vain (zweiter Durchlauf) und Vesper (erster Durchlauf) Fehler eingeführt; die Gegenprüfung (`introduced_defect`) hat sie verworfen. Beim Vesper-Text
  blieb deshalb alles beim Original (Last 17 → 17). Das ist das gewünschte Verhalten, zeigt aber, dass dieser Prüfer die engere Aufsicht der Pipeline braucht.
* **Empfehlung:** `human-audit` (Gemory) bleibt Standardprüfer: gleiche Treue, größere Wirkung auf Test E, keine eingeführten Fehler (zwei zweite Durchläufe wegen Länge verworfen, bei `research-code` zwei Durchläufe wegen eingeführter Fehler und einer ohne Verbesserung). HauhauCS ist als zweiter Prüfer brauchbar (mehr Rohbefunde bei
  Erzähltext, die Pipeline bestätigt davon wenige) und wird nur auf Wunsch gewählt.
* **Zeit:** Ein Durchlauf kostet je nach Text 15 Sekunden (guter Text) bis 8,5 Minuten (Kurzgeschichte mit 2.000 Wörtern); Test-E-Texte brauchen 70 bis 270 Sekunden. Die Pipeline läuft als Auftrag, nicht im Chat-Takt.

### Bericht

`result.quality.report`: `overall` (Zahl aus dem Durchschnitt der gemessenen Dimensionen, begrenzt durch die Dichte der Regelbefunde; dazu die absolute Befundsumme vor
und nach der Korrektur), `dimensions` (natürliche Sprache, KI-typische Muster, Wiederholungen, Grammatik, Klarheit, Stimmkonsistenz, Auftragstreue, Inhaltstreue, Erzählkontinuität)
und `findings` mit Stelle, Problem, Begründung, Schweregrad, Vorschlag, Status und ob korrigiert. **Eine Dimension, die die Regeln nicht messen können (Stimme, Auftragstreue ohne
Vorgabe, Kontinuität ohne Story-Bibel), steht als „nicht gemessen“ mit Grund da und bekommt keine Zahl.** Die Zahlen zählen Befunde; sie sind kein Beleg für Urheberschaft und
keine Erkennungswahrscheinlichkeit. Ein Text wird nicht auf 100 getrieben.

### Prüfmodell

Der Prüfer ist ein eigener Aufruf: Schreiben und Beurteilen sind getrennt. Standard ist `human-audit` (Gemory-Gewichte mit dem Human-Writing-Profil). Mit
`CREATIVE_STUDIO_AUDITOR=research-code` (HauhauCS) oder im Aufruf `auditor` können die anderen Modelle prüfen (`story`, `vain`, `vesper`, `orion`). Es ist immer nur ein
großes Modell geladen; ein Wechsel zwischen Schreiber und Prüfer lädt das andere Modell nach.

### Modellvergleich bleibt fair

Originale werden nie angefasst. Die Funktion „Human-Writing-Audit“ eines Vergleichs läuft nur mit Regeln (kein Modell, keine GPU) und legt den Bericht als Variante neben das
Original; „Überarbeitete Fassung“ führt die Pipeline aus und legt das Ergebnis als zweite Variante ab. Menschliche Bewertungen gehören zum Original. Kein Modell sieht die Ausgabe eines anderen.

## Tests

`python3 tests/creative-studio-quality.py` deckt zwölf voneinander unabhängige Texte ab (Deutsch und Englisch: Beschreibung,
Literatur, Artikel, Devlog, Technik, Website mit Markdown, Fachbegriffe und Zitate, ein bereits guter Text, ein Text mit
mehreren Fehlern) sowie die Negativfälle: verfälschte Zahl, Version und Code, geschützter Name, beschädigte Links und
Codeblöcke, bewusste Stilmittel, erfundene Befunde, Modellausfall, Müll vom Modell, Durchlaufgrenze und Endlosschleife.
Das Modell ist dabei geskriptet. Alles andere (Regeln, Verankerung, Patch-Validator, Schutz, Nahtprüfung, Receipt) läuft echt.
`tests/creative-studio-content.py` prüft den Ablauf im Server, einschließlich einer englischen Anfrage in einem
fremden Ordner, einer Geschichte und der Prüfung eines vorhandenen Dokuments.
