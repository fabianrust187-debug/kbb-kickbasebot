# KBB v0.8.6 — Bundesliga-Liveticker-Ausfall abgefangen (28.11.2026)

- **Fix:** Ein unvollständiger/ausgefallener Kickbase-Besitzerindex darf den ESPN-Bundesliga-Liveticker nicht mehr dauerhaft blockieren. Nach einer kurzen Wartezeit von standardmäßig 60 Sekunden werden aktuelle ESPN-Ereignisse trotzdem gepostet, mit deutlichem Hinweis auf möglicherweise fehlende Manager-Markierungen.
- **Besitzer-Update:** Sobald die Kickbase-Besitzerabfrage wieder funktioniert, aktualisiert der Bot solche Meldungen direkt, statt sie doppelt zu veröffentlichen. Die Korrektur fügt keine zweite Ping-Benachrichtigung hinzu.
- **13 Manager:** Die Kickbase-Besitzerprüfung verwendet die aktuelle Liga-Größe von 13 statt ggf. einer veralteten Discloud-Konfiguration von 14.
- **Nachholung:** Nach einem Neustart werden noch nicht gemeldete Ereignisse aus heute laufenden und bereits beendeten Bundesliga-Partien nachgeholt. Der Bot durchsucht bis zu 500 der jüngsten Liveticker-Nachrichten nach bekannten Event-Markierungen, um Dopplungen zu vermeiden.
- **Startverhalten:** Der Liveticker und Transferfeed starten jetzt unabhängig von der teils langsamen Aktualisierung der Benachrichtigungs-Button-Nachricht.
- **Diagnose:** Ein periodischer Logeintrag meldet ESPN-Spielanzahl, laufende Spiele und ausstehende Besitzerkorrekturen. API-/Versandfehler werden weiterhin protokolliert.
- **Tests:** Simulation geprüft: Ereignis während Besitzer-API-Ausfall nach Wartezeit gepostet, nicht erneut gepostet, und bei Rückkehr der API in derselben Nachricht ergänzt.
- **Grenze:** Ein tatsächlicher Live-Betriebs- oder Discloud-Status kann nur anhand der Hosting-Logs bzw. eines Tests nach dem Deployment bestätigt werden.

**Erforderlich:** Discloud Rebuild/Restart; bei fehlenden Meldungen die Logs auf `Bundesliga V5 poll`, `owner health`, `DEGRADED`, `post failed` und `poll failed` prüfen.
