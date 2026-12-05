# v0.8.7 — Bundesliga live ticker: second data source (05.12.2026)

Problem: The Transferfeed continued publishing on December 5 but no Bundesliga goal events appeared. Transferfeed and Bundesliga ticker use separate data sources and schedulers, so transfer activity does not prove that the ESPN ticker is healthy. The exact upstream/Discloud cause requires production logs.

Changes:
- Primary ESPN scoreboard and summary remain the preferred Bundesliga data source.
- If ESPN's scoreboard is missing, a match summary fails or scoreboard totals exceed the parsed goal events, the scheduler loads OpenLigaDB as a **free, keyless goal-only fallback**.
- OpenLigaDB returns matchday goals, score progression, scorer, match minute, penalties and own-goal flags where available. It does not expose reliable assists, red cards or injury events; these are not invented.
- Fallback looks up the current season (e.g. `bl1/2026` for 2026/27), filters matches by Europe/Berlin local date, and caches the result for 3 minutes to minimize requests to the community-funded API (ODbL).
- Cross-provider duplicate protection uses canonical match club names plus incremental score as a stable goal identity and persists `KBBGOALSEM:` in Discord post footers. If ESPN comes back later, the same goal is not posted twice. Existing marker-based replay protection remains.
- New helper tests cover 2026/27 season date selection, goal/own-goal/penalty parsing, time-zone filtering, canonical club names and semantic duplicate keys.
- `/kbb liveticker-status` now shows the fallback event count/error separately from ESPN.
- Existing manager tags use the Kickbase owner lookup where available; if unavailable the previous degraded-owner behavior applies.
- The production channel is unchanged: `1549519679968510022`. Transfers are unchanged.

Manual release step: Discloud Rebuild/Restart from main, then run `/kbb liveticker-status` on Discord and check `Bundesliga V5 OpenLigaDB fallback`, `ESPN scoreboard`, and `post failed` in Discloud logs. Actual hosted delivery must be verified there; code tests alone are not a live production check.

Sources: OpenLigaDB official Swagger: https://api.openligadb.de/index.html, OpenLigaDB-samples (ODbL): https://github.com/OpenLigaDB/OpenLigaDB-Samples
