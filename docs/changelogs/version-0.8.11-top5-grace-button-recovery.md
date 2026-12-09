# KBB Bot v0.8.11 – Nachfrist-Button nach Neustart wieder gültig

## Beobachteter Fehler (09.12.2026)
Im Kanal #top5-abgabe erschien um 03:44 Uhr der Nachfrist-Button für Dienstag, 08.12.2026, 22:00 Uhr (2/13 nicht fristgerecht). Ein unmittelbar folgender Klick wurde fälschlich mit **„Diese Nachfrist-Aktion gehört nicht zur aktuellen gültigen Runde“** abgelehnt.

## Ursache im Code
Der Knopf kodiert das ursprüngliche Dienstagsdatum. Der Klick-Handler hatte das Datum jedoch erneut aus dem lokalen `activeRound.createdAt` abgeleitet. Nach einer lokalen Runden-Wiederherstellung kann dieser Zeitstempel neu gesetzt sein und auf den Dienstag der Folgewoche zeigen. Das ist eine nachvollziehbare Fehlerursache im Code; ohne Discloud-Protokolle ist der konkrete Produktionsablauf nicht abschließend bewiesen.

## Reparatur
- Der normale Weg bleibt unverändert, wenn der lokale aktive Rundenstand zur gedrückten Frist passt.
- Falls sich der lokale Stichtag unterscheidet, wird der **echte Bot-Button** anhand Urheber, Komponentenkennung, Erstellungszeit, Kanal und Kalenderfenster geprüft.
- Der Bot rekonstruiert die betroffene Runde **lesend aus den originalen Discord-Nachrichten**: bestätigter Rundenstart bzw. ursprüngliche Fristmeldung, ursprüngliche Abgaben samt Zeitstempeln, Freistellungen und die aktuellen 13 Manager.
- Wiederhergestellte Abgaben aus anderen Spieltagsfenstern werden ausgeschlossen. Eine korrigierte oder nachträglich bearbeitete Marktwertmeldung macht einen pünktlichen Spieler nicht nachträglich verspätet.
- Eine bereits begonnene andere Runde, ein manipulierter/alter Button, fehlende 13er-Managerliste oder unvollständiger Discord-Verlauf führen zu einer erklärenden Fehlermeldung statt zu einer ungesicherten Strafankündigung.
- **Ausgabe für 08.12.2026:** Kas123 noch offen, **3.000.000 €** wiederholter Verstoß; Kuguzer hat Nathan Tella verspätet eingetragen, **2.000.000 €**, keine erneute Spielerabgabe. Nachfrist für tatsächlich noch offene Abgabe: **09.12.2026, 22:00 Uhr (Berlin)**.
- Die Ankündigung landet ausschließlich in `#ankündigungen`; beim ersten Veröffentlichen darf `@everyone` gepingt werden. Ein erneuter Admin-Klick aktualisiert nur dieselbe Bot-Meldung **ohne nochmaliges Pingen**.
- Die Prüfung der Vorstrafen nutzt nun die richtige Berliner Zeitzone auch in Sommerzeit.
- Es werden keine Top-5-Runden zurückgesetzt, keine Abgaben gelöscht und keine Kickbase-Geldstrafen automatisch abgebucht.

## Verifikation
7 simulierte Tests bestanden: Winter-/Sommerzeit, Erst-/Wiederholungsverstöße, Rechteprüfung, Einmal-@everyone und Bearbeitung, Ablehnung unbestätigter Buttons, Ablehnung veralteter Runden, Wiederherstellung eines gerade erzeugten Buttons nach lokaler Datumsverschiebung. Syntaxprüfungen erfolgreich.

## Deployment
GitHub `main` v0.8.11. **Discloud Rebuild/Restart erforderlich**. Der tatsächliche Discord-Produktionsklick wurde ohne Discloud-Zugang nicht durchgeführt.