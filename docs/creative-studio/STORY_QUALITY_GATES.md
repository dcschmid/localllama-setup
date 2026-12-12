# Story-Qualitätsprüfungen: Kontinuität, Ergebnisse, Ende, Muster, Export

Die Story-Pipeline (Planung → Story-Bibel → Kapitel schreiben → Prüfen → nächstes Kapitel → Gesamtprüfung → Illustrationen → Export)
bleibt wie sie ist. Dieser Stand ergänzt sie um gezielte Prüfungen. Es gibt keine neue Engine, keinen neuen Dialog und kein weiteres Modell:
alle Modellaufgaben laufen weiter über Qwen4 Unbound, mit denselben Rollen, Checkpoints und der Wiederaufnahme nach einem Neustart.
Der Code liegt in `libexec/creative_studio_storyqa.py` (rein deterministisch) und in kleinen Ergänzungen von `creative_studio_production.py`.

```
Kapitel schreiben → Sprachprüfung + Story-Audit (bestehend)
                  → Continuity Gate (neu, ein Schritt im Audit)  ──► bestätigter Widerspruch → vorhandener Korrekturlauf (≤ 2)
                  → [letztes Kapitel, Rennstory] Ergebnisprüfung (neu, deterministisch)
                  → Illustration → nächstes Kapitel
Gesamtprüfung: Bogen (bestehend) → Ending Gate (neu) → Muster-Audit (neu) → Bildprüfung (bestehend)
Export: bauen → validieren (bestehend) → Paketprüfung (neu, mit gezielter Bildreparatur) → Qualitätsbericht
```

## Continuity Gate

Nach jedem fertigen Kapitel vergleicht ein Modellaufruf (Rolle `audit`) das Kapitel mit Plan, Bibel, den Beobachtungen der früheren Kapitel
und dem **Story-Zustandsregister**. Er prüft Figuren und Eigenschaften, Orte und Strecken, Zeitfolge, frühere Ereignisse, Verletzungen und technische
Schäden samt Reparatur und deren Folgen, Beziehungen und Konflikte, offene Handlungsstränge und Weltregeln. Bei Rennstories zusätzlich Starterfeld,
Runden, Überholmanöver, Platzierungen, Defekte, Boxenstopps, Streckengefahren und Regeln.

- **Beleg ist Pflicht.** Ein Befund braucht ein exaktes Zitat der Fehlerstelle und die wörtlich kopierte frühere Aussage (`related_quote`). Ein Zitat, das
  nicht im Text steht, verwirft der Code. Ein zweiter, unabhängiger Aufruf bestätigt oder widerlegt jeden zentralen Befund (die bestehende Verifikation).
- **Keine Vermutung über das Starterfeld.** Der Prompt verbietet, das Feld auf die benannten Hauptfiguren zu begrenzen; gezählt wird nur, was der Text sagt.
- **Zustandsregister.** Das Gate trägt je Kapitel bis zu 14 belegte Zustände ein (Verletzung, Schaden, Reparatur offen/erledigt, Beziehung, Konflikt, offener
  Strang, Weltregel, Starterfeld, Ort/Strecke). Die nächsten Kapitel sehen sie im Kanon (`STORY STATE LEDGER` im Abschnitt „Prior chapter observations“).
  So fällt ein ausgebauter Motor auf, der im nächsten Kapitel wie selbstverständlich läuft.
- **Korrektur.** Ein bestätigter Widerspruch läuft in den bestehenden `improve`-Schritt: kleinste Korrektur mit exaktem Vorher/Nachher, Prüfung gegen den
  Kanon, erneutes Audit der neuen Fassung (inklusive Gate). **Höchstens zwei Revisionen.** Bleibt der Widerspruch, **pausiert** der Auftrag mit
  `pause_reason=blocker` und nennt Stelle und Begründung; es gibt kein PASS. Die Originalfassung bleibt als Version und im Beleg
  (`original_version`, `original_hash`, `quality_history`) erhalten.
- **Ausfall des Modells.** Eine unbrauchbare Antwort wird einmal wiederholt. Danach steht der Bereich als `NOT CHECKED` im Bericht, nie als PASS.

## Rennergebnisse und Meisterschaft (optionaler Spezial-Auditor)

Er läuft nur, wenn die Geschichte nach Plan und Text eine Rennstory ist (mindestens drei verschiedene Rennbegriffe). Alle anderen Geschichten
laufen unverändert. Ein zweiter Aufruf je Kapitel erfasst **nur, was der Text sagt**: Rennen, Platzierung je Fahrer (0 = nicht genannt), Ausfall oder
Disqualifikation, Aussagen zum Starterfeld und ob eine Meisterschaft angekündigt oder entschieden wird. Jeder Eintrag braucht ein exaktes Zitat.

Im letzten Kapitel berechnet `creative_studio_storyqa.verdict()` **deterministisch**:

| Fall | Ergebnis |
| --- | --- |
| Keine Meisterschaft angekündigt | nicht angewendet |
| Angekündigt, nirgends entschieden | `unresolved` → bestätigter Blocker |
| Genannter Meister weicht von den Ergebnissen ab | `contradiction` → bestätigter Blocker |
| Genannter Meister passt | `consistent` → PASS |
| Genannter Meister lässt sich aus Ergebnissen oder Regeln nicht prüfen | `unverifiable` → WARNING |

- **Rennsieger ist nicht Meister.** Der Bericht führt beides getrennt (`winners` und `champion`).
- **Regeln.** Verbindlich ist das Riff-Racers-Punktesystem aus dem Spiel (`docs/world-championships.md`, `foundation/results.json`): 25-20-16-13-11-9-7-5-4-3-2-1,
  DNF und Disqualifikation 0 Punkte, Tie-Break nach Punkten, Anzahl der ersten bis zwölften Plätze, letzter klassifizierter Platz, stabiler Fahrer-Identität.
  Es gilt, wenn die Geschichte Riff Racers nennt. Eine Punktetabelle im Kanon der Geschichte („Scoring: 10, 6, 3“) hat Vorrang. **Ohne Regeln werden keine Punkte
  erfunden**: Eine versprochene, ungelöste Meisterschaft ist dann ein Befund mit dem Hinweis auf eine Autorenentscheidung.
- **Unbekannte Ergebnisse.** Fehlt ein Platz, rechnet das Modul mit Grenzen (0 bis zum besten freien Platz) und nennt einen Meister nur, wenn kein anderer Fahrer
  und kein Fahrer des unbenannten Feldes ihn mehr einholen kann. Das Feld wird nie auf die genannten Fahrer begrenzt.
- **Auflösung.** Entscheiden die genannten Ergebnisse die Meisterschaft, schreibt der Korrekturlauf einen kurzen Schlussabsatz (`championship_closing`), der den
  berechneten Meister nennt. Das ist ein eigener Weg, weil der Patch-Validator neue Namen und Zahlen in einem Vorher/Nachher bewusst ablehnt. Der Absatz wird auf
  Länge, Wiederholung, Platzhalter und den Namen des Meisters geprüft und danach neu auditiert. Ein falsch genannter Meister braucht die Entscheidung des Autors
  (welche Seite stimmt, Ergebnis oder Aussage?), das Studio pausiert.

## Ending Gate

Vor dem Abschluss beantwortet ein Aufruf (Rolle `whole-audit`) sieben Fragen mit ja/teilweise/nein, Begründung und Zitat: Ist der zentrale Konflikt abgeschlossen,
sind die Figurenbögen nachvollziehbar, haben Entscheidungen Folgen, werden frühere Ereignisse aufgegriffen, ist das Finale vorbereitet, gibt es ungeklärte
Widersprüche, **endet die Geschichte oder nur das letzte Kapitel**.

- Ein **offenes Ende** ist erlaubt, wenn es beabsichtigt ist: der Plan nennt es („bewusst offen“, „open-ended“ …), oder das Modell belegt die Absicht mit einem
  Zitat aus dem Text. Dann zählen offener Konflikt, fehlender Abschluss und offenes Finale nicht als Fehler. Widersprüche und fehlende Folgen zählen weiter.
- Es gibt keine erzwungenen Happy Ends. FAIL entsteht nur bei „nein“ mit belegtem Zitat zum zentralen Konflikt, zu Widersprüchen oder zum Ende. Unbelegtes ist WARNING.
- Ein unvollständig beantworteter Fragebogen ist `NOT CHECKED`.

## Muster über alle Kapitel (Human-Writing-Audit)

Der Code sammelt deterministisch Kandidaten (`pattern_candidates`): wiederkehrende Wortfolgen und Bilder, wiederholte Reaktionsformeln („heart pounding“, „knuckles white“),
Ketten gleich beginnender Sätze, die Form „nicht X, nur Y“ und wiederholte Rückblicke. Dialog zählt nicht. Der Aufruf (Rolle `human-audit`) urteilt je Kandidat,
ob ein bewusstes Leitmotiv vorliegt (`leitmotif: yes` wird verworfen, ebenso Plan-Motive), und sucht zusätzlich übererklärte Figurenentwicklung, generische
Kapitelschlüsse und redundante Szeneninformationen. Jeder Befund trägt ein exaktes Zitat und, wenn vorhanden, die frühere Stelle. **Es sind nur Hinweise (WARNING),
nie automatische Umschreibungen**, damit die Erzählstimme erhalten bleibt.

## Illustrationen und Export

Nach `exports.validate` prüft `validate_package` die tatsächlich geschriebenen Dateien: jede referenzierte Datei existiert, liegt mit relativem Pfad **innerhalb** des
Pakets (kein `..`, kein absoluter Pfad, kein URL-Schema, kein Rückwärtsschrägstrich), ist ein vollständiges PNG (Signatur, Prüfsummen, `IEND` ohne Reste, dekodierbare Bilddaten),
gehört in den richtigen Abschnitt (Cover vor dem ersten Kapitel, `images/chapter-NN.png` unter Kapitel NN), jedes Kapitel hat genau eine Illustration, gleiche Bilddaten in
zwei Plätzen und fehlender Alt-Text sind Warnungen. Dasselbe gilt für `manuscript.md`. Der MDX-Compiler hat zuvor das Dokument übersetzt.

Fehlt oder zerbricht ein Bild, erzeugt das Studio **genau diesen Platz einmal neu** (vorhandener `art_variant`-Weg, ein Bildauftrag) und baut den Export erneut. Die
Kapitel werden nicht neu geschrieben. Gelingt es nicht, endet der Auftrag mit `production_export_images`, die Pflichtbilder stehen im Bericht, und kein Download wird freigegeben.

## Qualitätsbericht

`public_job` liefert für jede Story `quality_report`; das Studio zeigt ihn kompakt im Produktionsfenster (Abschnitt „Qualitätsbericht“, aufklappbar, offen bei WARNING und FAIL).

| Prüfung | Quelle |
| --- | --- |
| Kapitel vollständig | Belege der Kapitel |
| Narrative Continuity / Character Consistency / Plot Logic / World Rules | Befunde des Audits und des Gates nach Aspekt (`continuity`, `character`, `plot`, `world`), Plot Logic zusätzlich die Meisterschaft |
| Ending Quality | Ending Gate |
| Human-Writing-Audit | offene objektive Sprachfehler der Kapitel und Muster über alle Kapitel |
| Illustration Validation / Export Validation | Paketprüfung |
| Racing Results | nur bei Rennstories mit Meisterschaft |

Status: `PASS`, `WARNING`, `FAIL`, `NOT CHECKED`. Gesamtstatus: FAIL vor NOT CHECKED vor WARNING vor PASS. **Ein nicht gelaufener Bereich ist nie ein PASS**, und ein Auftrag,
der nicht abgeschlossen ist, ist es auch nicht. Jedes Problem nennt Kapitel, Textstelle (und Vergleichsstelle) und die Begründung.

## Tests

- `python3 tests/creative-studio-storyqa.py` (58 Tests): Referenz `tests/fixtures-story/test2.mdx` (unverändert, Prüfsumme), die acht Pflichtfälle, Meisterschaftslogik, Ende, Muster, Bericht
  und die Gates in der echten Zustandsmaschine mit skriptierten Modellantworten.
- `python3 tests/creative-studio-storyqa-real.py` lässt die Gates mit dem echten Modell auf einer vorhandenen Geschichte laufen (Beleg: `docs/results/story-quality/`).
- `node tests/creative-studio-production.mjs` (Firefox) prüft den Qualitätsbericht im Produktionsfenster.

## Echte Läufe mit Qwen4 Unbound (2026-12-12)

Belege: `docs/results/story-quality/`. Alle Läufe auf einer isolierten Studio-Instanz (Kopie der Live-Datenbank, Port 8791). Der Bildgenerator und der Router sind geteilt,
die Testbilder liegen daher in der echten Bildgalerie.

**1. Die Gates auf der Referenzgeschichte `test2.mdx`** (`test2-gates/`, `tests/creative-studio-storyqa-real.py`, Plan und Ordnerwissen des Originallaufs):

- Erkannt und berechnet: Die Meisterschaft ist angekündigt und nie entschieden (**FAIL**, Racing Results). Berechnet aus den genannten Platzierungen nach den Riff-Racers-Regeln:
  Rhythm Kaur 65, Zoe Volt 45, Mika 41 Punkte, Meister wäre Rhythm Kaur. Der Korrekturlauf würde dafür einen Schlussabsatz schreiben.
- Ein echter Fund des Zustandsregisters und der Prüfung: die zwei Zeitangaben zur Erkundung der Abkürzung („last night“ gegen „yesterday“) widersprechen sich innerhalb von Kapitel 1.
- Zwei Fehlalarme des ersten Laufs (eine wiederholte Dialogzeile als „Character Consistency“, eine Lücke, die das Modell selbst „not a contradiction“ nannte) waren bestätigte Blocker. Behoben mit Prompt
  und Filter (`qa.hedged`); der zweite Lauf meldet beides nicht mehr.
- Das Muster-Audit wurde im ersten Lauf abgeschnitten (`story_output_truncated`) und ist jetzt begrenzt (höchstens 8 Muster, Zitate unter 25 Wörtern, 4500 Token).

**2. Dreikapitellauf** (`e2e-three-chapter-partial/`), Briefing wie bei `test2`, mit dem bestehenden Ordnerwissen:

- Planung: zwei Autorenentscheidungen (`revise`, dann `accept`), wie in den früheren Läufen.
- Kapitel 1 lief durch. In **Kapitel 2** fand das Continuity Gate sechs bestätigte Widersprüche, darunter die Platzierungsbuchführung im Rennen (Platz fünf, dann drei, dann vier), zwei Sprunghöhen,
  „three days ago“ gegen „one day apart“ und einen **nicht reparierten Schaden** aus Kapitel 1 (Mikas Kart nach dem Qualifying-Unfall). Die automatische Korrektur scheiterte an zwei Stellen:
  1. Der Patch-Validator verbot jede Änderung von Zahlen, auch die kleinste Korrektur („2.4 → 2.1 seconds“, „Three → Four karts“). Behoben: Zahlen dürfen sich ändern, wenn der bestätigte Kontinuitätsbefund
     jede neue Zahl selbst nennt (Namen und Zeiten bleiben geschützt, Tests in `QuantityCorrectionTests`).
  2. Die erneute Prüfung des korrigierten Textes fand jedes Mal andere bestätigte Befunde, die Annahmeregel (`improvements`) lehnte den Kandidaten ab. Das Studio pausierte mit `blocker`, wie vorgesehen.
- Ich habe als Autor in sechs Runden korrigiert (`author-edit-ch2.json`), danach lief Kapitel 2 durch. **Kapitel 3** pausierte am Meisterschafts-Gate. Die Meldung „Her first championship point“ galt als versprochene
  Meisterschaft, obwohl die Geschichte eine laufende Saison beschreibt (Fehlalarm, behoben mit `qa.points_only`); die Platzierungen waren zudem unvollständig. Danach fand die Prüfung sechs weitere Abweichungen
  von Plan und Text. Ich habe diesen Lauf an dieser Stelle **bewusst beendet**, er ist nicht abgeschlossen (Zustand in `state.json`). Der Lauf hing nicht, jede Pause ist wiederaufnehmbar.
- Ehrlich: Das Gate macht die Pipeline bei einem Modell, das Platzierungen schlecht fortschreibt, deutlich strenger und häufiger autorenpflichtig. Eine Geschichte mit vielen Rennen braucht Autorenzeit.

**3. Einkapitel-Lauf von Planung bis Export** (`e2e-one-chapter/`, 572 Wörter, Kapitel und Titelbild 1024×576):

- Alle Stufen liefen im echten Studio: Planung, Kapitel mit Continuity Gate, Ende-Gate, Muster-Audit, Illustration und Titelbild, Manuskript, Export (MD, MDX, ZIP), Paketprüfung.
  Der Beobachter des Studios (Hash, Manifest, Bilder, ZIP gegen die HTTP-Downloads) bestand, `exit 0`.
- Ein bestätigter Blocker nach dem Schreiben (die Abkürzung fand in Runde zwei statt drei statt, wie der Plan es verlangt); ich habe die beiden Sätze als Autor korrigiert. Danach alle Kontinuitätsprüfungen PASS.
- Qualitätsbericht des Laufs: Gesamtstatus **WARNING**; sechs Muster-Hinweise (wiederholte Erklärungen derselben Information), Illustration PASS, Export PASS, Ende PASS (bewusst offen).
- Viewer: Das ausgepackte Paket wurde mit `tests/creative-studio-mdx-view.mjs` im Firefox gerendert; Titelbild und Kapitelbild zeigen sich im richtigen Abschnitt (1024×576).

Nicht belegt: ein vollständiger Dreikapitellauf bis zum Export mit den Gates. Der Lauf mit drei Kapiteln pausierte vor Ende; die Gates von Planung bis Export sind im Einkapitellauf und in den skriptierten Tests (58) belegt.
