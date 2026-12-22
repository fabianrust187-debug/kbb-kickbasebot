# v0.9.0 – Zweite Liga im Liveticker (187 ZWEITELIGABANDE)

## Ziel
Der Discord-Server hat seit 22.12.2026 einen eigenen Bereich „Bundesliga 2“. Der Bot bedient ab dieser Version beide Kickbase-Ligen parallel: Die zweite Liga **187 ZWEITELIGABANDE** bekommt denselben Liveticker- und Transfer-Service wie Liga 1, aber mit ihren eigenen Besitzerdaten und in ihrem eigenen Kanal.

## Änderungen
- **Neues Modul `src/utils/leagueContext.js`:** Liga-Kontexte für Liga 1 (Default, unverändertes Verhalten) und Liga 2. Liga 2 ist fest verdrahtet mit dem Liveticker-Kanal `1585047878290907306` (🔥・liveticker in der Kategorie „Bundesliga 2“) und der Discord-Rolle **Liga 2** (`1585047564829335585`) als Benachrichtigungsrolle. Ein Button-Toggle wie in Liga 1 gibt es für Liga 2 in v1 nicht: Wer die Liga-2-Rolle hat, wird bei seinen Spielern markiert.
- **Liga-Auflösung pro Liga getrennt:** `kickbaseApi.js`, `kickbaseFeed.js` und `kickbaseOwnershipReliable.js` cachen Liga-IDs jetzt pro Liga-Key statt als Singleton. Der Kickbase-Account (Token/Login) bleibt gemeinsam – beide Ligen gehören zum selben Account. Liga 2 wird über `KICKBASE_LEAGUE2_NAME` (Default `187 ZWEITELIGABANDE`) oder optional `KICKBASE_LEAGUE2_ID` aufgelöst.
- **Besitzer-Snapshots pro Liga:** Cache und laufende Snapshot-Builds in `kickbaseOwnershipReliable.js` sind pro Liga getrennt; ein Liga-2-Snapshot enthält nur Liga-2-Manager und -Kader. Die Gesundheitsprüfung bleibt für Liga 1 absolut (13 aktive Manager). Für Liga 2 wird die Vollständigkeit relativ zu den gefundenen Managern beurteilt, bis `KICKBASE_LEAGUE2_MANAGER_TARGET` gesetzt ist.
- **Transfer-Feed als Instanz pro Liga:** `kickbaseTransferFeedScheduler.js` nimmt optional einen Liga-Kontext. State und Running-Guard sind per `guildId:leagueKey` getrennt, die Dubletten-Wiederherstellung liest nur den Verlauf des eigenen Kanals. Liga 2 startet im neuen Kanal mit sauberer Baseline (kein Nachposten alter Transfers, `KBB_TRANSFER_INITIAL_BACKFILL` unverändert möglich).
- **Bundesliga-Liveticker V5 als Instanz pro Liga:** `bundesligaLiveFeedSchedulerV5.js` nimmt optional einen Liga-Kontext. State/Running-Guard sind per `guildId:leagueKey` getrennt, Kanal und Besitzer-Snapshot kommen aus dem Kontext, die Embed-Fußzeile trägt den jeweiligen Liga-Namen. Dedup/Recovery laufen nur gegen den eigenen Kanalverlauf. Ohne Kontext ist das Verhalten exakt das bisherige Liga-1-Verhalten; der `KBB_GOAL_CHANNEL_ID`-Hack wirkt weiterhin nur auf den Liga-1-Default.
- **`liveTickerNotifications.js`:** `getLivetickerNotificationEnabledUserIds` akzeptiert eine optionale Rolle (Default: Liga-1-Benachrichtigungsrolle). Steuerungsnachricht, Button und Send-Guard bleiben Liga 1 vorbehalten.
- **`bot.js`:** Startet zusätzlich die Liga-2-Instanzen von Transfer-Feed und Bundesliga-Liveticker. Ein Liga-2-Startfehler wird protokolliert, ohne die Liga-1-Feeds als ungesund zu markieren.
- **`/kbb liveticker-status`** diagnostiziert weiterhin Liga 1 (Default-Kontext).

## Tests
- Neue Tests in `test/leagueContext.test.js` (4 Tests, komplett ohne echte Kickbase-/Discord-Zugriffe, HTTP gestubbt):
  - Liga-Kontexte tragen die produktive Verdrahtung (Kanal-/Rollen-IDs, Liga-Namen, Defaults).
  - State-Keys trennen beide Ligen auf derselben Guild.
  - Transfer-Feed löst beide Ligen getrennt auf und cached pro Liga (Liga-1-Ergebnis wird durch Liga 2 nicht überschrieben).
  - Besitzer-Snapshots werden pro Liga gebaut und gecacht; der Liga-1-Stub-Snapshot mit 3 Managern bleibt wie bisher „INCOMPLETE_OWNERSHIP“ (absolute 13er-Prüfung), der Liga-2-Snapshot ist mit relativer Prüfung gesund und enthält keine Liga-1-Besitzer.
- Gesamte Suite: **66/66 Tests bestanden** (62 Bestand + 4 neu), Syntaxprüfung aller geänderten JS-Dateien erfolgreich.

## Release
Geänderte Dateien in GitHub-main, **Discloud Rebuild/Restart erforderlich**. Danach `/kbb liveticker-status` auf Discord prüfen (Liga-1-Diagnose) und im Liga-2-Liveticker auf die ersten Meldungen warten. Das tatsächliche Live-Verhalten (Tore/Transfers der Liga 2 im neuen Kanal) ist erst nach dem Neustart beim nächsten Spieltag bzw. Transfer sichtbar und konnte vorher nicht live abgenommen werden. Keine neuen Pflicht-Variablen: Ohne gesetzte `KICKBASE_LEAGUE2_*`-Werte greifen die produktiven Defaults.
