# v0.8.12 — Kas123 Wiederholungsverstoß & gelöschte Strafankündigung

## Ausgangslage am 09.12.2026
Die ursprüngliche Top-5-Nachfristankündigung hatte Kas123 fälschlich als Erstverstoß (2.000.000 €) erfasst. Tatsächlich war der Verstoß am 03.11.2026 bereits dokumentiert: **3.000.000 € Wiederholungsverstoß**. Die falsche Nachricht in `#ankündigungen` wurde vom Administrator bereits gelöscht.

## Änderungen
- Die wiederholte Strafe wird mit den tatsächlich gespeicherten Discord-Manager-IDs, der aktuellen Discord-Mitgliedschaft (Username, Anzeigename und Nickname) und den alten Verstoßnachrichten abgeglichen. Der Wert hängt nicht mehr ausschließlich von `manager.username` nach einer Wiederherstellung ab.
- Die Ankündigung enthält **Kas123: 3.000.000 € (Wiederholungsverstoß)**, **Kuguzer: 2.000.000 € (Erstverstoß)**. Kuguzers verspätete Abgabe (Nathan Tella) bleibt eingetragen; eine zweite Spielerabgabe ist nicht notwendig.
- Für die bereits gelöschte Dezember-Meldung führt der automatische Korrekturlauf **keine Änderung und kein neues @everyone** aus, sondern überlässt die Neuveröffentlichung dem autorisierten Admin-Button in `#top5-abgabe`.
- Ein Klick auf **Nachfrist-Ankündigung erstellen** legt eine neue Nachricht in `#ankündigungen` an. Ein erneuter Klick bearbeitet diese bestehende Nachricht ohne erneutes Pingen.
- Die gültige Nachfrist ist **09.12.2026, 22:00 Uhr (Europe/Berlin)**. Die genaue Frist, berechtigte Manager und erhaltene Abgaben werden unverändert geprüft.
- Keine automatische Strafenabbuchung und kein Top-5-Rundenreset.

## Tests und Veröffentlichung
- Zehn simulierte Regressionstests bestanden, darunter der neue Fall **„falsche Ankündigung gelöscht, Button erneut drücken“** inklusive aktualisierter Discord-Namensauflösung und Vermeidung von Doppelposts.
- GitHub `main`, Version **0.8.12**.
- **Discloud Rebuild/Restart erforderlich**; der Live-Versand kann erst nach dem Administrator-Klick bestätigt werden.
