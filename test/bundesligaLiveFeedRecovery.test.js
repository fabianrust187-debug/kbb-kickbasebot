import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { semanticGoalKey, fetchOpenLigaDbGoals } from "../src/utils/openLigaDbFallback.js";

// Isolate the scheduler's core logic without Discord, ESPN or Kickbase HTTP.
// This prevents accidental network requests and still exercises the same
// state machine used by the production module.
const schedulerSource = readFileSync(new URL("../src/utils/bundesligaLiveFeedSchedulerV5.js", import.meta.url), "utf8")
  .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];/gm, "")
  .replace(/^\s*import\s+[^\n]+from\s*["'][^"']+["'];/gm, "")
  .replace(/\bexport\s+(?=(async\s+)?function|const|let|class)/g, "");

test("a missing Kickbase ownership API does not silence ESPN goals indefinitely; a recovered owner updates the same post", async () => {
  let now = 0;
  let ownershipHealthy = false;
  const sent = [];
  const edits = [];

  class MockDate extends Date {
    static now() { return now; }
  }
  const game = {
    id: "fake-match",
    status: { type: { state: "in", completed: false } },
    competitions: [{
      competitors: [
        { id: "home", homeAway: "home", team: { displayName: "Heimteam" } },
        { id: "away", homeAway: "away", team: { displayName: "Auswaertsteam" } },
      ],
    }],
  };
  const board = { events: [game] };
  const summary = {
    scoringPlays: [{
      scoringPlay: true, type: { text: "Goal" },
      clock: { displayValue: "30'" },
      team: { id: "home" },
      participants: [{ type: { text: "scorer" }, athlete: { displayName: "Testspieler" } }],
      period: { number: 1 }, homeScore: 1, awayScore: 0,
    }],
  };
  const fakeFetch = async url => ({
    ok: true,
    json: async () => String(url).includes("scoreboard") ? board : summary,
  });
  const channel = {
    isTextBased: () => true,
    messages: {
      fetch: async arg => typeof arg === "string"
        ? { edit: async payload => { edits.push(payload); } }
        : new Map(),
    },
    send: async payload => {
      const id = String(sent.length + 1);
      sent.push({ ...payload, id });
      return { id };
    },
  };
  const guild = {
    id: "test-guild",
    client: { user: { id: "bot-id" } },
    channels: { fetch: async () => channel },
    members: { cache: new Map(), fetch: async () => null },
  };

  const cryptoStub = {
    createHash: () => ({
      update() { return this; },
      digest: () => "abcdef0123456789abcdef0123456789abcdef",
    }),
  };
  const values = {
    process: { env: { KBB_GOAL_CHANNEL_ID: "test-channel", KBB_GOAL_OWNER_GRACE_MS: "15000" } },
    crypto: cryptoStub,
    advanceBundesligaGoalScore: () => ({ home: 1, away: 0, verified: true, conflict: false }),
    semanticGoalKey,
    fetchOpenLigaDbGoals,
    buildKbbEmbed: payload => payload,
    getManagers: () => [],
    findOwnerInOwnershipSnapshot: () => null,
    getReliableKickbaseOwnership: async () => ownershipHealthy
      ? { ok: true, players: [], managers: [] }
      : { ok: false, code: "INCOMPLETE_OWNERSHIP", error: "No squads", players: [] },
    applyManagerAliases: map => map,
    normalizeManagerKey: value => value,
    resolveManagerAlias: () => null,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Date: MockDate,
    URL,
    AbortController,
    fetch: fakeFetch,
    setTimeout,
    clearTimeout,
    Intl,
  };
  const processGuild = new Function(
    ...Object.keys(values),
    `${schedulerSource}\nreturn processGuild;`,
  )(...Object.values(values));

  // The first observation should queue the goal as a backfill candidate.
  await processGuild(guild);
  assert.equal(sent.length, 0);

  now = 35_000;
  await processGuild(guild);
  assert.equal(sent.length, 0);

  now = 51_000;
  await processGuild(guild);
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].description, /Besitzerabgleich vorübergehend eingeschränkt/);

  now = 105_000;
  await processGuild(guild);
  assert.equal(sent.length, 1, "same event must not be posted twice");

  ownershipHealthy = true;
  now = 140_000;
  await processGuild(guild);
  assert.equal(sent.length, 1);
  assert.equal(edits.length, 1, "the original message is updated, not reposted");
  assert.doesNotMatch(edits[0].embeds[0].description, /Besitzerabgleich vorübergehend eingeschränkt/);
});
