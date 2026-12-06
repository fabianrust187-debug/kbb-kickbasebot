# v0.8.9 — Top-5-Autostart 04.12.2026 nachholen

## Fehler
Die Top-5-Runde der 187 KICKBASEBANDE vom 01.12.2026 wurde mit 13/13 Managern abgeschlossen. Die nächste Runde hätte am **Freitag, 04.12.2026 um 20:00 Uhr** starten müssen, blieb aber aus.

Zwei mögliche Ausfallpfade in der vorhandenen Logik:
1. Die Spielplanprüfung nutzte ausschließlich ESPN und wertete dessen leere Ergebnisse als spielfreies Wochenende. Nach dem Liveticker-Ausfall war das nicht zuverlässig.
2. Nach einem Hosting-Restart kann die Wiederherstellung eine neue lokale `createdAt`-Zeit für bereits abgeschlossene alte Abgaben besitzen. Ein gespeicherter Friday-Key allein garantiert daher keine echte neu gestartete Runde.

## Reparatur
- **Bestätigte Spieltage:** Der DFB bestätigt Spieltag 12 für den 04.–06.12.2026 und Spieltag 13 für den 11.–13.12.2026. Diese beiden Freitagsfenster werden unabhängig von ESPN erkannt; die ausdrücklich bestätigte Länderspielpause 13.11.2026 bleibt gesperrt.
- **Zweite Spielplanquelle:** Falls ESPN leer bleibt oder fehlschlägt, prüft der Bot den Bundesliga-1-Spielplan über OpenLigaDB. Nur bestätigte Begegnungen führen zum Start; bei fehlender Verifikation wird kein falscher Spieltag gestartet.
- **Versäumte Starts nachholen:** Die automatische Startprüfung gilt weiterhin Freitag 20 Uhr bis Dienstag 22 Uhr. Der Bot kann die Runde für Freitag auch noch am Samstag/Sonntag nach einem Restart einrichten.
- **Alte Abgaben sicher behandeln:** Submissions aus der geschlossenen 01.12.-Runde werden nicht als neue aktuelle Abgaben gewertet. Der alte Rundenverlauf bleibt beim Reset archiviert.
- **Idempotenz:** Ein nachgeholter Startmarker von Samstag/Sonntag wird demselben Freitagsfenster zugeordnet. Damit wird nicht jede Minute eine neue Runde gestartet.
- **Mehrere Discord-Seiten:** Die Startmarker-Prüfung durchsucht bei Bedarf bis zu 500 Nachrichten statt nur die neuesten 100. Ist das Ergebnis nicht sicher, wird nicht automatisch zurückgesetzt.
- **Abgeschlossene aktuelle Runde:** Wenn alle aktuellen Abgaben bereits erledigt sind, wird die Runde selbst dann nicht erneut geöffnet, wenn die Startmeldung in Discord gelöscht wurde.
- **Discord-Fehler:** Misslingt die Abfrage bestehender Startmeldungen, wird nicht blind zurückgesetzt.
- **Bestehende aktuelle Abgaben:** Wenn eine Runde bereits Abgaben nach Freitag 20:00 besitzt, fehlt aber nur der Marker, wird dieser zusammen mit dem Button repariert – ohne Abgaben zu löschen.
- **Feste Liga-Größe:** 13 aktive Manager.
- **Frist für die nachzuholende Runde:** Dienstag **08.12.2026, 22:00 Uhr** (Europe/Berlin).
- **Test:** Sechs simulierte Regressionstests bestanden (offizielle Freitagstermine trotz ESPN-Ausfall, alternative Spielplanquelle, alter Abschluss + idempotenter Nachholstart, Erhalt bereits eingetragener aktueller Abgaben).

## Bereitstellung
GitHub-main aktualisiert. Discloud **Rebuild/Restart** erforderlich; eine tatsächliche Discord-Liveabnahme war ohne direkten Hosting-Zugriff nicht möglich.

Manuelle Notfallfunktion: `/kbb top5-start` (Admin) startet ausdrücklich eine neue Runde. **Nicht gleichzeitig mit automatischem Nachholstart ausführen**, um das Archiv unnötigerweise nicht zu resetten.

Quellen:
- https://datencenter.dfb.de/datencenter/bundesliga/2026-2027/12
- https://datencenter.dfb.de/datencenter/bundesliga/2026-2027/13
