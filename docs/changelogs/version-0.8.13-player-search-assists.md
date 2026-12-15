# KBB Bot v0.8.13 – Spielersuche und Vorlagen

- El Oahdi / ElOuahdi und mehrteilige Namen: kanonische Schreibweise mit API-Abgleich, begrenzte Teilwortsuche und Vorschläge bei Tippfehlern. Unklare Treffer müssen durch erneute Eingabe bestätigt werden; keine automatische Zuordnung fremder Einzeltreffer oder identischer Namen mit verschiedenen IDs.
- ESPN-Torereignisse: auch geordnete `athletesInvolved` in `keyEvents` ohne Rollenlabel (Torschütze, Vorlagengeber), explizite Vorlagentexte und zusätzliche Kommentarformate berücksichtigen. Keine geratenen Vorlagen bei Elfmetern/Eigentoren. ESPN-Tore haben Vorrang vor OpenLigaDB; Ersatzquelle bleibt verfügbar und bestätigte spätere Vorlagen werden in bestehende Meldungen übernommen.
- Prüfungen: 11 Regressionstests aus den beiden betroffenen Testdateien mit simulierten API-/Discord-Antworten in einem JavaScript-Testharness erfolgreich; zusätzlich 15 gezielte Logikprüfungen. Kein vollständiger Node/npm- oder Live-Test.
- Discloud: Rebuild/Restart von main erforderlich; Hosting-Deployment und tatsächliche Spieltagsdaten nicht durch diese Tests verifiziert.
