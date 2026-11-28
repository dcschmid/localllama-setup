# Universelles Task-Status-System

Jeder länger laufende Auftrag des Studios (Story-Produktion, Inhalts- und Artikelauftrag, Bild, Recherche) hat denselben Statusvertrag, dieselbe Oberfläche und dieselbe Laufzeitlogik. Das Backend ist die einzige Quelle der Wahrheit. Das Frontend erfindet keinen Zustand, keinen Prozentwert und keine Zeit.

## Vertrag

`libexec/creative_studio_tasks.py` liest die gespeicherten Jobs der Tabelle `jobs` (und für Story-Produktionen die abgeleitete Monitor-Sicht samt Live-Signalen) und bildet sie auf einen Datensatz ab. Die Funktionen sind rein und werden von `tests/creative-studio-tasks.py` gegen gespeicherte Jobformen und gegen alle Jobs der Live-Datenbank (nur lesend) geprüft.

| Feld | Bedeutung |
| --- | --- |
| `id`, `type`, `service`, `title` | Job-ID, Art (`story_production`, `story_plan`, `content`, `article`, `image`, `research`), Dienst, Anzeigename |
| `status` | einer von 14 Zuständen (unten) |
| `step` `{id, number, started_at}` | aktueller Schritt, Kapitel- oder Rundennummer, Beginn des Schritts, soweit gespeichert |
| `next` `{id, number}` | der nächste tatsächlich geplante Schritt. `null`, wenn keiner geplant ist oder der Auftrag wartet bzw. endet |
| `progress` `{done, total, unit, parts?}` | verifizierte Zählung gespeicherter Artefakte oder Schritte. Bilder liefern `percent` nur, wenn der Bilddienst einen Wert meldet |
| `created_at`, `finished_at` | persistierte Zeitpunkte. Daraus entsteht die Gesamtlaufzeit |
| `last_saved_at` | letzte gespeicherte Änderung des Jobs |
| `last_heartbeat_at`, `last_progress_at` | nur dort gesetzt, wo das Studio sie beobachtet (Produktions-Worker). Sonst `null` und in der Oberfläche „vom Studio nicht erfasst“ |
| `waiting` `{reason, model?}` | worauf der Auftrag wartet: Worker, GPU, Bilddienst, Modellanfrage (`prefill`, `generating`, …) |
| `requires_user_action`, `action` | echte Benutzerentscheidung (`decision`, `chapter_approval`, `art_review`, `plan_review`, `quality_review`, `language_retry`) |
| `error` `{code, step, number}` | Fehlercode und betroffener Schritt. Der Text steht im Browser, der Code nur in den Details |
| `retries`, `health`, `model` | Wiederholungen, Gesundheitsstufe der Produktion, verwendetes Modell |
| `session_id`, `chat_title` | zugehöriger Chat, für Direktlink und Seitenleiste |

## Zustände

| Status | Quelle |
| --- | --- |
| `queued` | gespeichert `queued`, oder Produktion wartet auf den Worker |
| `waiting_for_resources` | Bildjob `waiting_gpu`, Bildschritt eines Auftrags wartet auf den Bilddienst, Artikel wartet auf Modellressourcen |
| `starting` | Bildjob `submitting`/`loading`, Produktion wird eingerichtet |
| `running` | ein Backend-Schritt läuft |
| `waiting_for_model` | Modellanfrage offen (Schreiben, Planen, Dossier), mit Slot-Zustand `prefill` oder `generating`, soweit der Router ihn meldet |
| `validating` | Audit, Prüfung, Faktencheck, Recherche-Verifikation |
| `auto_fixing` | bestätigte Befunde werden automatisch korrigiert |
| `retrying` | begrenzter automatischer Wiederholungsversuch |
| `paused` | bewusst angehalten (durch den Nutzer) |
| `blocked_user` | Entscheidung, Freigabe oder Sichtprüfung nötig |
| `failed`, `cancelled` | gespeichert |
| `partial` | Auftrag teilweise abgeschlossen, oder Export unvollständig. Nie als `completed` ausgegeben |
| `completed` | alle verbindlichen Schritte und Artefakte vorhanden |
| `connection_lost` | nur im Browser. Das Backend kann es nicht sehen. Die Oberfläche zeigt den letzten bekannten Stand plus den Hinweis, dass der Auftrag im Backend weiterläuft |

## Schnittstellen

- `GET /api/tasks` liefert alle laufenden, wartenden und in den letzten 6 Stunden beendeten Jobs, `server_time` und eine Zusammenfassung (`active`, `running`, `waiting`, `paused`, `attention`, `failed`). Sichtbarkeit und Papierkorb folgen dem Organizer.
- `GET /api/tasks/<id>` liefert einen einzelnen Job (für ältere Jobs im Chatverlauf).
- `GET /api/tasks/events` ist ein Server-Sent-Events-Strom für das ganze Browserfenster: `tasks` (komplette Liste, nur wenn sich etwas Sichtbares ändert) und `heartbeat` alle 2 Sekunden mit `server_time` und den Uhrwerten (`last_saved_at`, `last_progress_at`, `last_heartbeat_at`) der aktiven Jobs. Fenster von 10 Minuten, der Browser verbindet sich neu.
- Der Strom ersetzt das Polling nur, solange er liefert. Ohne frisches Ereignis fragt der Browser höchstens alle 6 Sekunden. Ein verborgener Tab schließt den Strom und fragt nicht ab.
- Die Story-Produktion behält ihren eigenen Strom `GET /api/production/jobs/<id>/events` für die ausführliche Ansicht.

## Laufzeit

Der Browser berechnet `Laufzeit = (finished_at oder Serverzeit jetzt) − created_at`. Die Serverzeit kommt aus jeder Antwort und jedem Heartbeat (`Versatz = lokale Zeit − Serverzeit`). Dadurch stimmt die Zeit nach einem Browser-Neustart, bei falscher Uhr des Rechners und nach einem Neustart des Studios (die Zeitpunkte stehen in der Datenbank). Beendete Jobs zeigen die feste Laufzeit. Es gibt keine Restzeit und keine Prognose. Die Uhr tickt über `<time data-task-clock>` einmal pro Sekunde ohne Neurendern und wird nicht vorgelesen.

## Oberfläche

- `TaskProgress` (`tasks.ts`, `taskCard`): derselbe Block in jeder Auftragskarte. Statuspille mit Symbol und Text, Laufzeit, aktueller Schritt, Wartegrund, Hinweis bei ruhigem Worker, Zählung oder unbestimmte Aktivitätsanzeige, „Als Nächstes“, ausklappbare Zeiten und technische Details.
- Globale Aufgabenanzeige: Chip in der Kopfzeile („2 Aufträge laufen, 1 wartend“, „1 Auftrag benötigt deine Entscheidung“) und Popover mit Gruppen „Benötigt dich“, „Läuft und wartet“, „Kürzlich beendet“. Jeder Eintrag verlinkt den Chat.
- Seitenleiste: kleiner Punkt am Chat mit offenem Auftrag. Gelb bei Entscheidung, Puls bei laufendem Auftrag, still bei Warten.
- Ansagen für Screenreader: eine neue Entscheidung, ein Abschluss oder Fehler, der Verbindungsverlust. Keine Token, keine Sekunden. Das erste Listing wird nur gemerkt, bereits vorhandene Aufträge werden nicht angesagt.

## Prüfung

```bash
python3 tests/creative-studio-tasks.py          # Vertrag: Zustände, Schritte, Fortschritt, Entscheidungen, echte DB (lesend)
python3 tests/creative-studio-tasks-live.py     # echter Studio-Server, Fake-Bilddienst: Warten, Fortschritt, Abschluss, Neustart, Abbruch, Strom
python3 tests/creative-studio-production.py --serve-fixture 18702
NODE_PATH=<playwright> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-tasks.mjs   # Firefox, 15 Prüfungen inkl. axe
```

## Einschränkungen

- Heartbeat und Fortschrittszeit gibt es nur für Story-Produktionen. Inhalts-, Artikel-, Bild- und Recherche-Jobs zeigen `last_saved_at` und, wo vorhanden, die Meldung des Bilddienstes. Ein Hänger dieser Dienste wird deshalb nie behauptet, nur das Zeitlimit beendet sie. Die Aktivitätsregistrierung (`creative_studio_activity.py`) auf diese Worker auszuweiten wäre der nächste Schritt.
- Das Register der Live-Signale liegt im Speicher des Studio-Prozesses. Nach einem Neustart fehlt der Heartbeat bis zum nächsten Schritt, gespeicherter Stand und Laufzeit bleiben.
- Die Liste ist auf 120 Jobs und 6 Stunden Rückblick begrenzt. Ältere Jobs lädt ein Chat einzeln über `/api/tasks/<id>`.
- Die Pausieren-, Fortsetzen- und Abbrechen-Knöpfe bleiben in den Auftragskarten der jeweiligen Workflows. Die globale Anzeige verlinkt dorthin, sie steuert keine Jobs.
