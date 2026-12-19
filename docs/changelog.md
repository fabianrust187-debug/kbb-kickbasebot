# KBB Kickbase Bot — Changelog

## Version 0.8.14 — Winter-Reset und ESPN-Vorlagen

- Top-5-Pause: 18.12.2026, 20 Uhr bis 08.01.2027, 20 Uhr; erste Frist 12.01.2027, 22 Uhr (Berlin).
- Keine Fristprüfung, Nachfriststrafe oder Abgabe während des Resets; bisherige Abgaben und Historie bleiben erhalten.
- ESPN-Originalquelle: unbeschriftete Torschützen/Vorlagen-Teilnehmer in bestätigten Torereignissen, verschachtelte Kommentare, Kopfballtore und korrekte Reihenfolge bei fehlender Halbzeit ausgewertet. OpenLigaDB bleibt Tor-Ersatzquelle ohne erfundene Vorlagen.
- Tests und Prüfumfang: siehe `docs/changelogs/version-0.8.14-winter-reset-assists.md`.

## Version 0.8.5 — November-Länderspielpause / Top-5-Termine

- Der offizielle DFB-Spielplan wird für die November-Pause 2026 als datierter Schutz berücksichtigt: **kein** automatischer Top-5-Start am **13.11.2026**.
- Wiederaufnahme am Freitag, **20.11.2026 um 20:00 Uhr**, zum Bundesliga-Spieltag vom 20.–22.11.; Abgabefrist Dienstag, **24.11.2026 um 22:00 Uhr** (Europe/Berlin).
- Ein übersprungener Freitag wird im Scheduler nicht länger fälschlich als gestartete Runde verbucht.
- `/kbb top5-status` zeigt während der Pause nach Abschluss der vorherigen Runde den verifizierten nächsten Start und die konkrete neue Frist; in einer laufenden Runde wird das berechnete Deadline-Datum angezeigt.
- Keine rückwirkende Änderung bisheriger Abgaben, Strafen oder Zeitstempel.
- Quellen: https://www.dfb.de/rahmenterminkalender und https://datencenter.dfb.de/de/competitions/bundesliga/seasons/2026-2027/matchday/10


## Version 0.8.4 — Top-5-Freistellung einzelner Manager

- Neuer Admin-Befehl `/kbb top5-befreien manager:@Nutzer grund:Freitag im Minus`.
- Freigestellte Manager müssen in dieser Runde keinen Spieler abgeben und werden bei der Fristprüfung nicht als fehlend oder verspätet bewertet.
- Beispiel: 12 Spielerabgaben + 1 Freistellung schließen die Runde bei 13/13 automatisch ab.
- Status und Abschlussmeldung unterscheiden tatsächliche Spielerabgaben von Freistellungen.
- Freistellungen werden als Bot-Nachricht im Top-5-Kanal gesichert und nach Discloud-Neustarts wiederhergestellt.
- Neue Top-5-Runden beginnen wieder ohne Freistellungen; abgeschlossene Runden behalten die Informationen im Archiv.
- Die Funktion ist nur für Manager auf der aktiven Liste nutzbar, blockiert doppelte Freistellungen und überschreibt keine bestehende Spielerabgabe.


## Version 0.4.6 — Kickbase Market Value Archive

### New

- Top-5 submissions can now resolve players through a read-only Kickbase v4 integration.
- The bot searches the entered player name, resolves the Kickbase player ID and fetches the current market value at submission time.
- Public Top-5 submission messages now include the stored market value.
- `/kbb top5-status` and the completed-round summary now show each stored market value.
- Added `/kbb top5-history` to access historic Top-5 submissions and their market values later.
- `/kbb top5-history manager:@User` can filter the archive by manager.
- `/kbb top5-history anzahl:50` can show up to 50 recent entries.

### Stored Data

Each new resolved submission stores:

- Discord manager ID
- submitted player name
- resolved Kickbase player name
- Kickbase player ID
- market value at submission time
- timestamp when the market value was fetched
- competition ID
- league ID when available
- submission timestamp

### Durable History

- The market value is also written into the public bot submission message in the Top-5 channel.
- Discord therefore remains a durable recovery/archive source even if Discloud replaces local JSON files during a deploy.
- Recovery now parses market values from those historic bot messages.

### Player Validation

- Ambiguous player names are no longer silently assigned to a random player.
- If multiple players are plausible, the bot returns possible matches privately and asks for a more exact name.
- If no player can be found, the submission is not stored until the name is corrected.

### API Availability

- The integration is read-only. It does not buy, sell or modify players in Kickbase.
- If the Kickbase API is temporarily unavailable or not configured, the Top-5 submission itself is still accepted so the deadline workflow is not blocked; its market value is stored as unavailable.
- Authentication supports either `KICKBASE_TOKEN` or `KICKBASE_EMAIL` + `KICKBASE_PASSWORD` through Discloud environment variables.
- Real Kickbase credentials/tokens must never be committed to GitHub.

## Version 0.4.5 — Top-5 Button Cleanup

### Improved

- The Top-5 channel now keeps **exactly one** submission-button message for the active round.
- Duplicate button messages created by rapid deploys, restarts or tests are automatically deleted.
- Button messages from older Top-5 rounds are deleted instead of only being disabled.
- After a round change, the scheduler removes stale buttons and keeps/posts only the current round's button.
- The cleanup runs automatically with the existing Top-5 scheduler, so no manual cleanup command is required.
- `/kbb top5` remains available as a fallback submission method.

## Version 0.4.4 — Weekly Top-5 Submission Button

### New

- The Top-5 channel now gets a persistent **🎯 Spieler abgeben** button for the active round.
- Pressing the button opens the same private player-name form as `/kbb top5`.
- The button is created automatically after bot startup and after every newly started Top-5 round.
- Old buttons from previous rounds are automatically disabled.

### Per-Manager Validation

- A manager who has not submitted yet can use the button and enter a player immediately.
- A manager who already submitted in the current round receives a private confirmation showing the player already submitted.
- Buttons from older rounds are rejected with a private stale-round notice.
- Once Tuesday 22:00 has been reached, the active round no longer accepts new submissions through the button.
- The public Discord button remains visually visible to everyone because Discord cannot disable one shared button for only one individual user; eligibility is therefore checked privately on every click.

## Version 0.4.3 — Tuesday Top-5 Deadline

### Changed

- The Top-5 deadline moved from **Monday 22:00** to **Tuesday 22:00 Europe/Berlin**.
- The automatic scheduler now publishes the deadline report every Tuesday from 22:00 onward, once per active round.
- `/kbb rules`, `/kbb league`, `/kbb top5-status` and `/kbb help` now show the Tuesday deadline.
- A round created on Tuesday at or after 22:00 automatically receives the following Tuesday as its next deadline.

### Current Round

- Existing submission timestamps are re-evaluated against the new Tuesday deadline.
- Submissions made before Tuesday 22:00 are therefore considered **on time** and are not reported as late.

## Version 0.4.2 — Incomplete Roster Deadline Handling

### Fixed

- `/kbb top5-missing` no longer fails when the manager roster is incomplete, for example **13/14**.
- The bot now still publishes all known managers who did not submit on time.
- Known late submissions continue to be shown with their exact submission time.
- Missing roster slots are shown as a warning instead of blocking the entire deadline report.
- Automatic deadline checks also continue to work with an incomplete roster.

### Improved Manager Handling

- If the manager roster is not yet full, a legitimate participant using `/kbb top5` is automatically added to the roster.
- Only when the roster is already full at 14/14 and an unknown user tries to submit is the submission blocked.
- `/kbb top5-status` now warns when roster entries are missing without claiming that the deadline system is disabled.
- `/kbb manager-list` now explains that deadline checks remain active even with an incomplete list.

## Version 0.4.1 — Top-5 Recovery & Deploy Safety

### Fixed

- Top-5 submissions are no longer silently lost after a clean deploy/rebuild.
- On bot startup, the bot scans the configured Top-5 Discord channel and reconstructs the active round from its own public submission messages.
- Original Discord message timestamps are restored as submission timestamps, so late submissions can still be detected correctly after a deploy.
- Historical submission messages are also used to recover known league managers.

### Manager Roster Persistence

- Once the manager roster reaches **14/14**, the bot automatically posts a Discord system snapshot of the complete manager list.
- The snapshot is not used to ping managers; it exists as a persistent recovery source inside Discord.
- After future deploys, the bot can restore all 14 managers from the latest system snapshot instead of relying only on local JSON files.
- A new snapshot is created automatically whenever the complete 14-manager roster changes.

### Round Recovery

- Automatic/manual round closures now post a visible **Neue Top-5-Runde gestartet** marker.
- Recovery only rebuilds submissions after the most recent round boundary, preventing old submissions from leaking into a new round.

## Version 0.4.0 — Automatic Top-5 Deadline Check

### New Features

- Added an automatic Top-5 deadline check every **Tuesday at 22:00 Europe/Berlin**.
- The bot posts the managers who did not submit in time directly in the configured Top-5 channel.
- Late submissions are detected by their saved submission timestamp. A player submitted after 22:00 is shown as **zu spät** with the submission time.
- After the automatic deadline post, the current Top-5 round is archived and a fresh round is started automatically.
- Added `/kbb top5-missing` for admins to publish the deadline result manually at any time.
- `/kbb top5-missing runde_abschliessen:true` can also close the current round and immediately start the next one.
- Added a persistent KBB manager roster so deadline checks know which managers are expected.
- Added `/kbb manager-add`, `/kbb manager-remove` and `/kbb manager-list`.
- `/kbb setup` can configure the Top-5 channel.
- `/kbb help`, `/kbb league`, `/kbb rules` and `/kbb top5-status` include deadline/manager information.

### Deadline Rules

- Deadline: **Tuesday, 22:00 Uhr**.
- Missing submission: manager has no submission for the active round by the deadline.
- Late submission: submission timestamp is after Tuesday 22:00 for that round.
- Automatic deadline output is deduplicated so it is posted only once per round/deadline.

## Version 0.3.2 — Public Nickname Change Notice

### Changed

- After a successful `/kbb name` submission, the bot now posts a public message in the same channel.
- The message shows the manager mention, the previous server name and the new Kickbase name.
- The private confirmation remains visible only to the manager who submitted the form.
- Nicknames are escaped before posting so formatting characters cannot break the announcement.
- Mentions are restricted to the renamed manager to prevent unwanted mass mentions.

## Version 0.3.1 — Kickbase Name Modal

### Changed

- `/kbb name` no longer requires a `nickname:` parameter.
- Running `/kbb name` now opens a private Discord input window.
- Managers enter their Kickbase account name in the modal and confirm it there.
- The bot changes only the nickname on the **187 KICKBASEBANDE Discord server**.
- The global Discord username, display name and names on other servers remain unchanged.
- `/kbb help` was updated to explain the new workflow.

### Permissions

- The bot needs **Manage Nicknames / Nicknames verwalten**.
- The bot role must be above the member role it should rename.
- Discord does not allow the bot to rename the server owner or members above its role.

## Version 0.3.0 — Kickbase Nickname Sync

### New Features

- Added `/kbb name nickname:<Kickbase-Name>`.
- Managers can now set their own Discord server nickname to their Kickbase account name.
- The command normalizes extra spaces and validates Discord's nickname length limit.
- The bot checks whether it has the required **Manage Nicknames** permission before changing a nickname.
- If Discord blocks the rename because of role hierarchy or server ownership, the bot returns a clear private error message.

### Notes

- The bot role must be above normal member roles in the Discord role hierarchy.
- The bot needs the Discord permission **Manage Nicknames / Nicknames verwalten**.
- The confirmation and error messages are ephemeral, so the channel stays clean.

## Version 0.2.0 — Top-5 Submission Workflow

### New Features

- Added `/kbb top5` for private Top-5 player submissions.
- The command is restricted to the configured Top-5 submission channel.
- Users enter the player name through a private Discord modal, so the channel stays clean.
- After a successful submission, the bot posts one public line with manager and player.
- Each manager can only submit one player per active Top-5 round.
- Added `/kbb top5-status` to show current submission progress.
- Added `/kbb top5-reset` for admins / server managers to start a new Top-5 round.
- When 14 managers have submitted, the bot posts an automatic summary.
- Added persistent Top-5 storage in `src/data/top5Submissions.json`.

## Version 0.1.0 — Initial Bot Foundation

### New Features

- Created the first project structure for the **187 KICKBASEBANDE** Discord Bot.
- Added Discord.js v14 setup.
- Added slash-command registration.
- Added `/ping` command.
- Added `/kbb help` command.
- Added `/kbb rules` command with the first rulebook for Saison 26/27.
- Added `/kbb league` command with league overview.
- Added `/kbb setup` command for storing rules and announcement channels.
- Added local guild settings storage.
- Added embed helper utilities.
- Added `.env.example`, `.gitignore` and README.

### Current League Defaults

- League: 187 KICKBASEBANDE
- Season: 26/27
- Start: 28.07.
- Managers: 14
- Starting capital: Team + 50 Mio
- Entry fee: 20 €
- Communication: Discord server

