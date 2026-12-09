# KBB Bot v0.8.10 – Top-5-Nachfrist mit Admin-Button (09.12.2026)

## Ziel
Falls nach Dienstag 22:00 Uhr nicht alle 13 Manager fristgerecht abgegeben haben, erscheint ein Admin-Button in #top5-abgabe. Nur Serveradministratoren bzw. Manager mit Server-verwalten-Recht können eine aktuelle Nachfrist-Ankündigung im festgelegten Kanal #ankündigungen auslösen.

## Verhalten
- Der Button wird nach dem regulären Fristende aus der tatsächlichen Top-5-Runde erzeugt; sonst keine Veröffentlichung.
- Beim Klicken werden **alle aktiven 13 Manager und ihre Abgaben neu geprüft**. Fehlende und verspätet nachgereichte Abgaben werden sauber getrennt.
- **Erster Verstoß: 2.000.000 €**, **Wiederholungsverstoß: 3.000.000 €**. Frühere, mit User-ID dokumentierte Top-5-Strafankündigungen werden im Discord-Verlauf dieser Saison gesucht; der am 03.11.2026 belegte Fall **Kas123** ist zusätzlich als bestätigter Vorfall hinterlegt.
- **Mittwoch, 09.12.2026, 22:00 Uhr (Europe/Berlin)** ist die Nachfrist für die Runde vom Dienstag, 08.12.2026; zukünftige Fristen werden direkt von der regulären Dienstagsfrist abgeleitet, einschließlich Sommerzeit.
- Nachfrist gilt nur für Manager, die bisher **gar keinen Spieler eingetragen** haben. Wer bereits verspätet nachgereicht hat, wird separat aufgeführt und muss nicht erneut abgeben. Bereits entstandene Strafe bleibt bestehen.
- Die Ankündigung enthält **echte Discord-Erwähnungen über Manager-IDs**, außerdem @everyone, mit kontrollierter erlaubter Erwähnung. Beim erneuten Klick wird die bereits vom Bot veröffentlichte Nachricht **bearbeitet**, nicht erneut mit @everyone gesendet.
- Button und Ankündigung werden anhand der regulären Frist identifiziert. Alte Buttons sind in einer neuen Runde ungültig. Bereits vorliegende Top-5-Abgaben werden nicht verändert.
- Wenn der Ankündigungskanal fehlt, die 13er-Managerliste nicht vollständig ist oder der Discord-Verlauf nicht zuverlässig lesbar ist, wird keine Meldung mit geratenen Daten veröffentlicht.
- **Kein automatischer Geldabzug in Kickbase**. Die Strafen sind von der Ligaleitung festzusetzen/umzusetzen.

## Prüfergebnisse
- Syntaxprüfung der neuen Datei erfolgreich.
- Vier neue Regressionstests bestanden: Berliner Frist (Winter/Sommer), Vorstrafenprüfung, Ankündigung mit 3 Mio. € für Kas123/2 Mio. € für Ersttäter inklusive Einmal-@everyone und Nachbearbeitung, Admin-Rechteprüfung.
- Simulierte Veröffentlichung und wiederholter Klick führen zu **einer einzigen Ankündigung**.

## Inbetriebnahme
GitHub main v0.8.10 gespeichert. **Discloud Rebuild/Restart** erforderlich; erst danach kann der Bot den Button im Discord anzeigen. Ein echtes Discloud-Deployment wurde nicht ausgeführt oder bestätigt.