# Design-System des Creative Studios

Die Oberfläche ist reines HTML, CSS und TypeScript (Astro statisch, keine UI-Bibliothek, keine externen Schriften). Das Design-System besteht deshalb aus Tokens in CSS und kleinen Funktionen, die Markup erzeugen. Neue Bereiche verwenden diese Bausteine und keine eigenen.

| Datei | Inhalt |
| --- | --- |
| `src/styles/global.css` | Farben (hell und dunkel), Abstände, Rundungen, Layout, Navigation, Chat, Editor, Organizer, Produktionsansicht |
| `src/styles/system.css` | Skalen für Typografie, Radien, Erhebung und Bewegung, Statustöne, gemeinsame Komponenten, Aufgabenanzeige, Ordnerwissen, Systemstatus |
| `src/lib/studio-ui.ts` | `button`, `iconButton`, `showDialog`, `dialogForm`, `describe` (Fehlertexte), `announce`, `markdown`, `plainTitle` |
| `src/lib/tasks.ts` | `taskCard`, `taskHost`, Aufgabenanzeige, Statustexte |
| `src/lib/icons.ts` | ein Satz Linien-Symbole (24 px, 1,65 px Strich) |

## Richtung

Warm und editorial, ruhig und lesbar. Papierfarbene Flächen, tiefes Braun statt Schwarz, ein Terrakotta-Akzent. Überschriften und Lesetext in Serifenschrift, Bedienelemente in humanistischer Sans. Keine Verläufe, kein Glühen, keine bunten Statusfelder: Ein Status ist eine kleine Pille mit Symbol und Text in einer von sechs Tonfarben. Rahmen nur, wo sie gliedern. Eine linke Linie in Tonfarbe kennzeichnet den Zustand eines Auftrags, ohne eine weitere Karte zu bauen.

## Tokens

- **Farbe** `--paper --surface --nav --soft --hover --ink --muted --line --control-line --accent --accent-hover --accent-wash --on-accent --focus`, dunkle Fassung unter `:root[data-theme="dark"]`. Alle Textfarben erreichen WCAG AA auf ihren Flächen, geprüft mit axe in beiden Themen.
- **Status** `--state-work --state-ok --state-warn --state-bad --state-pause` plus Wash-Flächen `--tone-wash-*`. Töne: `work`, `ok`, `warn`, `bad`, `pause`, `neutral`.
- **Typografie** `--text-xs … --text-3xl` (0,75 bis 3,6 rem), `--leading-tight/snug/body`, `--reading` (Serif), `--ui` (Sans). Eine Hierarchie für alle Seiten: `h1` `--text-2xl` (Chat-Titel auf zwei Zeilen begrenzt), Abschnitte `--text-xl/--text-lg` in Serif.
- **Abstand** `--space-1 … --space-6` (0,375 bis 3 rem), Zielgröße `--hit` 2,75 rem, Lesebreite `--measure` 44 rem und `--reading-measure` 68 ch.
- **Form** `--radius-sm`, `--radius`, `--radius-panel`, `--radius-pill`. **Erhebung** `--elevate-1/2`. **Bewegung** `--motion-fast/base`. `prefers-reduced-motion` setzt alle Animationen praktisch auf null, die Aktivitätsleiste wird zu einer ruhigen Fläche.

## Bausteine

| Baustein | Verwendung |
| --- | --- |
| Button | `.button`, `.button.primary`, `.button.quiet`; Icon-Button `.icon-button` (44 × 44 px) |
| Eingaben | `.field` für Text, Textarea, Select; Beschriftung immer sichtbar oder `sr-only` |
| Dialog | `showDialog`, `dialogForm`, native `<dialog>` mit Fokusrückgabe; breit mit `wide` |
| Popover | native `popover="auto"` (Aufgabenübersicht), schließt mit Escape und Klick daneben |
| Statuspille | `.status-pill[data-tone]` mit Symbol (`aria-hidden`) und Text |
| TaskProgress | `taskHost(id)` in jede Auftragskarte, füllt sich selbst aus dem Task-Store |
| Fortschritt | `<progress>` nur mit verifizierter Zählung, sonst `.task-activity` (`role="progressbar"` ohne Wert) |
| Inline-Hinweis | `.inline-message[data-tone]`, Fehler mit `role="alert"` |
| Leerer Zustand, Laden | `.empty-state`, `.skeleton`, Hinweis „… wird geladen“ |
| Kontextmenü | `Organizer.menu` als Dialog mit Aktionsliste, vollständig per Tastatur bedienbar |
| Bestätigung | Löschen fragt einmal an Ort und Stelle („Endgültig löschen?“). Vorschau mit Auswirkung bei Ordnern |
| Bildvorschau, Artefakt, Quelle | `imageMedia`, `previewImage`, `sourceLink`, Prüfdetails als `<details>` |

## Regeln

1. Ein Zustand wird immer mit Text und Symbol gezeigt, nie nur mit Farbe.
2. Technische Codes, IDs und Rohdaten stehen unter „Zeiten und technische Details“ oder „Erweitert“, nie in der Hauptansicht.
3. Jede Fehlermeldung beantwortet: Was ist passiert, welcher Schritt, ist das Ergebnis gespeichert, was kann ich tun. Texte stehen zentral in `describe` (`studio-ui.ts`).
4. Aktionen erscheinen nur, wenn sie im aktuellen Zustand möglich sind, und sind nach dem Klick gesperrt.
5. Standardwerte statt Formulare: Pflichtangaben nur, wo sie nötig sind (Ordnerwissen verlangt nur den Text).
6. Lange Inhalte brechen um (`overflow-wrap: anywhere`), keine horizontalen Scrollbalken bis 320 px Breite.
7. Der Fokus ist immer sichtbar (2 px Ring in `--focus`). `#main` bekommt nach der Navigation programmatisch Fokus, aber keinen Ring.
8. Neue Bereiche prüft `tests/creative-studio-sweep.mjs` automatisch (axe, Überlauf, Fokus), sobald sie als Route erreichbar sind.
