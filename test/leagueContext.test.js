import test from "node:test";
import assert from "node:assert/strict";

// The Kickbase modules read their configuration from the environment at
// import time, so pin a hermetic Liga-1/Liga-2 setup before importing them.
// All HTTP traffic is stubbed: no real Kickbase account or league is touched.
process.env.KICKBASE_TOKEN = "test-token";
delete process.env.KICKBASE_EMAIL;
delete process.env.KICKBASE_PASSWORD;
delete process.env.KICKBASE_LEAGUE_ID;
delete process.env.KICKBASE_LEAGUE2_ID;
delete process.env.KICKBASE_LEAGUE_NAME;
delete process.env.KICKBASE_LEAGUE2_NAME;
delete process.env.KICKBASE_LEAGUE2_MANAGER_TARGET;

const { LEAGUE_1, LEAGUE_2, resolveLeagueContext, leagueStateKey } = await import("../src/utils/leagueContext.js");
const { getLatestLeagueTransfers } = await import("../src/utils/kickbaseFeed.js");
const { getReliableKickbaseOwnership } = await import("../src/utils/kickbaseOwnershipReliable.js");

const LEAGUES = [
  { i: "111", n: "187 KICKBASEBANDE" },
  { i: "222", n: "187 ZWEITELIGABANDE" },
];
const MANAGERS = {
  111: [
    { i: "e1", n: "ChefEinsA" },
    { i: "e2", n: "ChefEinsB" },
    { i: "e3", n: "ChefEinsC" },
  ],
  222: [
    { i: "z1", n: "ChefZweiA" },
    { i: "z2", n: "ChefZweiB" },
    { i: "z3", n: "ChefZweiC" },
  ],
};
const fetchCalls = [];

function jsonResponse(data) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => data };
}

function squadPlayers(leagueId, managerId) {
  const suffix = leagueId === "111" ? "Eins" : "Zwei";
  return Array.from({ length: 8 }, (_, index) => ({
    i: `${managerId}-p${index + 1}`,
    fn: `Vor${index + 1}`,
    ln: `${suffix}${index + 1}`,
    tid: 5,
    mv: 1000,
  }));
}

globalThis.fetch = async url => {
  const parsed = new URL(String(url));
  const path = parsed.pathname.replace(/^\/v4/, "");
  fetchCalls.push(path);

  if (path === "/leagues" || path === "/leagues/selection") {
    return jsonResponse({ it: LEAGUES });
  }

  const feedMatch = path.match(/^\/leagues\/(111|222)\/activitiesFeed$/);
  if (feedMatch) {
    const leagueId = feedMatch[1];
    const entry = leagueId === "111"
      ? { i: "act-111", t: 15, dt: "2026-12-20T18:00:00.000Z", data: { byr: "ChefEinsA", slr: "KICKBASE", pn: "Fallback Eins", pi: "9001", trp: 1000000 } }
      : { i: "act-222", t: 15, dt: "2026-12-20T19:00:00.000Z", data: { byr: "ChefZweiA", slr: "KICKBASE", pn: "Fallback Zwei", pi: "9002", trp: 2000000 } };
    return jsonResponse({ af: [entry] });
  }

  const playerMatch = path.match(/^\/leagues\/(111|222)\/players\/(9001|9002)$/);
  if (playerMatch) {
    return jsonResponse(playerMatch[2] === "9001" ? { fn: "Max", ln: "Ligaeins" } : { fn: "Moritz", ln: "LigaZwei" });
  }

  const liveMatch = path.match(/^\/leagues\/(111|222)\/live$/);
  if (liveMatch) return jsonResponse({ u: [] });

  const squadMatch = path.match(/^\/leagues\/(111|222)\/managers\/(\w+)\/squad$/);
  if (squadMatch) return jsonResponse({ it: squadPlayers(squadMatch[1], squadMatch[2]) });

  const directoryMatch = path.match(/^\/leagues\/(111|222)\/(overview|ranking|managers|users|settings\/managers)$/);
  if (directoryMatch) return jsonResponse({ us: MANAGERS[directoryMatch[1]] });

  // teamcenter and any other squad variant: no players, primary squad wins.
  return jsonResponse({});
};

test("league contexts carry the production Liga-1 and Liga-2 wiring", () => {
  assert.equal(LEAGUE_1.key, "liga1");
  assert.equal(LEAGUE_1.leagueName, "187 KICKBASEBANDE");
  assert.equal(LEAGUE_1.livetickerChannelId, "1549519679968510022");
  assert.equal(LEAGUE_1.notificationRoleId, "1549523629811826708");

  assert.equal(LEAGUE_2.key, "liga2");
  assert.equal(LEAGUE_2.leagueName, "187 ZWEITELIGABANDE");
  assert.equal(LEAGUE_2.livetickerChannelId, "1585047878290907306");
  assert.equal(LEAGUE_2.notificationRoleId, "1585047564829335585");

  assert.equal(resolveLeagueContext(null), LEAGUE_1);
  assert.equal(resolveLeagueContext("liga2"), LEAGUE_2);
  assert.equal(resolveLeagueContext("unbekannt"), LEAGUE_1);
});

test("league state keys separate both leagues on the same guild", () => {
  assert.equal(leagueStateKey("guild-1", null), "guild-1:liga1");
  assert.equal(leagueStateKey("guild-1", LEAGUE_1), "guild-1:liga1");
  assert.equal(leagueStateKey("guild-1", LEAGUE_2), "guild-1:liga2");
  assert.notEqual(leagueStateKey("guild-1", LEAGUE_1), leagueStateKey("guild-1", LEAGUE_2));
});

test("transfer feed resolves and caches each league separately", async () => {
  const listCallsBefore = fetchCalls.filter(path => path === "/leagues").length;

  const liga1 = await getLatestLeagueTransfers({ limit: 5 });
  assert.equal(liga1.ok, true);
  assert.equal(liga1.leagueId, "111");
  assert.equal(liga1.leagueName, "187 KICKBASEBANDE");
  assert.equal(liga1.transfers.length, 1);
  assert.equal(liga1.transfers[0].buyer, "ChefEinsA");
  assert.equal(liga1.transfers[0].playerName, "Max Ligaeins");

  const liga2 = await getLatestLeagueTransfers({ limit: 5, league: LEAGUE_2 });
  assert.equal(liga2.ok, true);
  assert.equal(liga2.leagueId, "222");
  assert.equal(liga2.leagueName, "187 ZWEITELIGABANDE");
  assert.equal(liga2.transfers.length, 1);
  assert.equal(liga2.transfers[0].buyer, "ChefZweiA");
  assert.equal(liga2.transfers[0].playerName, "Moritz LigaZwei");

  const liga1Again = await getLatestLeagueTransfers({ limit: 5 });
  assert.equal(liga1Again.leagueId, "111", "Liga-1 cache must not be clobbered by Liga 2");

  const listCalls = fetchCalls.filter(path => path === "/leagues").length - listCallsBefore;
  assert.equal(listCalls, 2, "league list is fetched once per league, then cached per league");
});

test("ownership snapshots are built and cached per league", async () => {
  const liga1 = await getReliableKickbaseOwnership();
  assert.equal(liga1.leagueId, "111");
  assert.equal(liga1.leagueName, "187 KICKBASEBANDE");
  assert.equal(liga1.leagueKey, "liga1");
  // Liga 1 keeps its absolute health check (13 active managers): a 3-manager
  // stub snapshot must stay incomplete, exactly as before this change.
  assert.equal(liga1.ok, false);
  assert.equal(liga1.code, "INCOMPLETE_OWNERSHIP");
  assert.ok(liga1.players.length > 0);
  assert.ok(liga1.players.every(player => String(player.managerName).startsWith("ChefEins")));

  const liga2 = await getReliableKickbaseOwnership({ league: LEAGUE_2 });
  assert.equal(liga2.ok, true);
  assert.equal(liga2.leagueId, "222");
  assert.equal(liga2.leagueName, "187 ZWEITELIGABANDE");
  assert.equal(liga2.leagueKey, "liga2");
  assert.equal(liga2.players.length, 24);
  assert.ok(liga2.players.every(player => String(player.managerName).startsWith("ChefZwei")),
    "Liga-2 snapshot must not contain Liga-1 owners");

  const callsBefore = fetchCalls.length;
  const liga2Cached = await getReliableKickbaseOwnership({ league: LEAGUE_2 });
  assert.equal(liga2Cached, liga2, "healthy Liga-2 snapshot is served from its own cache");
  assert.equal(fetchCalls.length, callsBefore, "cache hit must not trigger new Kickbase requests");
});
