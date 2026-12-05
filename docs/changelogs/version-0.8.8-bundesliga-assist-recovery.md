# v0.8.8 – Bundesliga Vorlagengeber im Liveticker nachtragen

## Problem
v0.8.7 stellte mit OpenLigaDB die Torbenachrichtigungen bei ausbleibenden ESPN-Ereignissen wieder her. OpenLigaDB liefert keine bestätigten Vorlagen. Wenn ESPN die Vorlage später lieferte, wurde das bereits veröffentlichte Tor wegen des Dublettenschutzes vollständig übersprungen.

## Änderungen
- ESPN bleibt die Quelle für **bestätigte Vorlagen** und die dazugehörigen Kickbase-/Discord-Manager-Zuordnungen.
- OpenLigaDB liefert weiterhin die Tor-Ersatzmeldungen, wenn ESPN keine Tore sendet. Der Hinweis lautet nun „Vorlage nicht bestätigt“, statt zu behaupten, es gebe keine Vorlage.
- Tor und bestätigte ESPN-Vorlage werden über den bestehenden semantischen Tor-Schlüssel (Datum + Paarung + Spielstand) zusammengeführt. Bei OpenLigaDB-Toren kann die ESPN-Vorlage bereits vor Veröffentlichung eingesetzt werden.
- ESPN-Vorlagen, die **erst nach der Veröffentlichung** eintreffen, werden dem **bestehenden Discord-Tor-Embed** ergänzt. Kein zweiter Torpost, keine zusätzlichen Pings, Beibehaltung der ursprünglichen Tor-ID und des Ergebnisses.
- Beim Bot-Neustart lädt die Wiederherstellung aus dem Liveticker-Verlauf den Tor-Schlüssel, die Nachricht-ID und ggf. bereits bekannte Vorlagen, um später sicher zu korrigieren.
- Auch der getrennte Kickbase-Besitzer-Nachtrag darf eine bereits bestätigte Vorlage nicht wieder entfernen.
- Wenn ESPN dauerhaft keine Vorlageninformationen liefert, wird kein Name geraten oder aus unsicheren Quellen ergänzt.

## Tests
- Validierte Syntax des Bundesliga-Schedulers.
- Simuliert: OpenLigaDB-Tor ohne Vorlage, Neustart, ESPN-Vorlage nachträglich vorhanden => genau eine bestehende Nachricht editiert, mit Discord-Manager-Tag; keine doppelte Torbenachrichtigung.
- Simuliert: Unvollständige Kickbase-Besitzerinformationen, später ESPN-Assist plus erfolgreiche Besitzerabfrage => die endgültige Nachricht behält den bestätigten Assist und sendet keine zweite Meldung.
- Automatisierte Regressionstests in `test/bundesligaAssistRecovery.test.js`.

## Release
Geänderte Dateien in GitHub-main, **Discloud Rebuild/Restart erforderlich**. Die tatsächliche Liveabnahme im gehosteten Bot kann erst nach dem Deployment anhand eines echten Spielereignisses bestätigt werden.
