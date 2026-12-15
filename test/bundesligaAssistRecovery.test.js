import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  semanticGoalKey,
  fetchOpenLigaDbGoals,
} from "../src/utils/openLigaDbFallback.js";

const schedulerSource = readFileSync(
  new URL("../src/utils/bundesligaLiveFeedSchedulerV5.js", import.meta.url), "utf8",
).replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];/gm, "")
  .replace(/^\s*import\s+[^\n]+from\s*["'][^"']+["'];/gm, "")
  .replace(/\bexport\s+(?=(async\s+)?function|const|let|class)/g, "");

const managerId = "123456789123456789";
const match = {
  id: "ESPN-FRA",
  status: { type: { state: "post", completed: true } },
  competitions: [{
    competitors: [
      { id: "111", homeAway: "home", team: { displayName: "Sport-Club Freiburg" } },
      { id: "222", homeAway: "away", team: { displayName: "TSG Hoffenheim" } },
    ],
  }],
};
const summary = {
  scoringPlays: [{
    scoringPlay: true, type: { text: "Goal" },
    clock: { displayValue: "30'" }, team: { id: "111" },
    participants: [
      { type: { text: "scorer" }, athlete: { displayName: "Max Mustermann" } },
      { type: { text: "assist" }, athlete: { displayName: "Paul Vorlagenmann" } },
    ],
    homeScore: 1, awayScore: 0, period: { number: 1 },
  }],
};

function setup() {
  let now = 1;
  let espnAvailable = false;
  let ownersAvailable = true;
  const messages = new Map(), sent = [], edits = [], errors = [];

  class TestDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : ["2026-12-05T17:10:00.000Z"]));
    }
    static now() { return now; }
  }

  const requests = async url => {
    const resource = String(url);
    if (resource.includes("openligadb")) return {
      ok: true, json: async () => [{
        matchID: 54321, matchDateTimeUTC: "2026-12-05T14:30:00Z",
        team1: { teamId: 1, teamName: "SC Freiburg" },
        team2: { teamId: 2, teamName: "TSG 1899 Hoffenheim" },
        goals: [{ goalID: 10, scoreTeam1: 1, scoreTeam2: 0, matchMinute: 30, goalGetterName: "Max Mustermann" }],
      }],
    };
    return {
      ok: true,
      json: async () => resource.includes("scoreboard")
        ? { events: espnAvailable ? [match] : [] }
        : summary,
    };
  };

  const channel = {
    isTextBased: () => true,
    messages: { fetch: async arg => typeof arg === "string" ? messages.get(arg) : new Map(messages) },
    send: async payload => {
      const id = String(sent.length + 1);
      const msg = {
        id, author: { id: "bot-id" }, createdTimestamp: TestDate.now(),
        embeds: payload.embeds,
        async edit(data) {
          this.embeds = data.embeds;
          edits.push(data);
        },
      };
      sent.push(payload);
      messages.set(id, msg);
      return { id };
    },
  };
  const guild = {
    id: "test-guild", client: { user: { id: "bot-id" } },
    channels: { fetch: async () => channel },
    members: {
      cache: new Map([[managerId, {
        displayName: "bosen10", user: { username: "bosen10" },
      }]]),
      fetch: async () => null,
    },
  };
  const stubs = {
    process: { env: { KBB_GOAL_CHANNEL_ID: "test", KBB_GOAL_OWNER_GRACE_MS: "15000" } },
    Date: TestDate, fetch: requests, URL, AbortController, setTimeout, clearTimeout, Intl,
    crypto: { createHash: () => ({
      update() { return this; },
      digest: () => "abcdef0123456789abcdef0123456789abcdef",
    }) },
    // Discord embeds expose footer.text, not a bare footer string.
    buildKbbEmbed: x => ({ ...x, footer: { text: x.footer } }),
    getManagers: () => [{ userId: managerId, username: "bosen10" }],
    findOwnerInOwnershipSnapshot: player => player === "Paul Vorlagenmann" ? { managerName: "bosen10" } : null,
    getReliableKickbaseOwnership: async () => ownersAvailable
      ? { ok: true, players: [] }
      : { ok: false, code: "OWNER_DOWN", error: "Simulated unavailable owner API", players: [] },
    applyManagerAliases: map => map,
    normalizeManagerKey: name => String(name || "").toLowerCase(),
    resolveManagerAlias: () => null,
    advanceBundesligaGoalScore: () => ({ home: 1, away: 0, verified: true, conflict: false }),
    semanticGoalKey, fetchOpenLigaDbGoals,
    console: { log: () => {}, warn: () => {}, error: e => errors.push(String(e)) },
  };
  const createWorker = () => new Function(...Object.keys(stubs),
    schedulerSource + "\nreturn processGuild;")(...Object.values(stubs));
  return {
    sent, edits, errors, messages, guild, createWorker,
    espn: value => { espnAvailable = value; },
    owners: value => { ownersAvailable = value; },
    time: value => { now = value; },
  };
}

test("a verified ESPN assist is added to an existing OpenLigaDB post after restart, with no second goal post", async () => {
  const mock = setup();
  const firstProcess = mock.createWorker();
  await firstProcess(mock.guild);
  assert.equal(mock.sent.length, 1);
  assert.doesNotMatch(mock.messages.get("1").embeds[0].description, /Paul Vorlagenmann/);

  // Simulate process restart: fresh state must rediscover the goal's semantic
  // key from the existing Discord footer, not post it a second time.
  const secondProcess = mock.createWorker();
  mock.espn(true);
  await secondProcess(mock.guild);
  assert.equal(mock.sent.length, 1);
  assert.equal(mock.edits.length, 1);
  const post = mock.messages.get("1").embeds[0];
  assert.match(post.description, /🎯 Vorlage: \*\*Paul Vorlagenmann\*\* \(<@123456789123456789>\)/);
  assert.match(post.description, /Tor: OpenLigaDB • Vorlage: ESPN/);

  await secondProcess(mock.guild);
  assert.equal(mock.edits.length, 1, "assist must not be added twice");
  assert.equal(mock.sent.length, 1, "ESPN recovery must not duplicate the original goal");
});

test("ownership recovery must not erase the confirmed late assist", async () => {
  const mock = setup();
  mock.owners(false);
  const process = mock.createWorker();
  await process(mock.guild);
  assert.equal(mock.sent.length, 0, "during the owner grace period the goal remains pending");

  mock.time(10_000);
  await process(mock.guild);
  assert.equal(mock.sent.length, 0);
  mock.time(20_000);
  await process(mock.guild);
  assert.equal(mock.sent.length, 1);

  mock.owners(true);
  mock.espn(true);
  mock.time(90_000);
  await process(mock.guild);

  assert.equal(mock.sent.length, 1);
  assert.ok(mock.edits.length >= 1);
  assert.match(mock.messages.get("1").embeds[0].description, /🎯 Vorlage: \*\*Paul Vorlagenmann\*\* \(<@123456789123456789>\)/);
  assert.ok(mock.edits.every(edit => edit.allowedMentions?.parse?.length === 0),
    "editing old messages must not ping all managers");
});


test("ESPN keyEvents ordered athletes restore assist without typed roles", () => {
  const parse = new Function(schedulerSource + "\nreturn goalPeople;")();
  const item = { type: { text: "Goal" }, athletesInvolved: [
    { displayName: "Max Mustermann" }, { displayName: "Paul Vorlagenmann" },
  ] };
  assert.deepEqual(parse(item, "keyEvents"), { scorer: "Max Mustermann", assist: "Paul Vorlagenmann" });
  assert.equal(parse(item, "commentary").assist, null);
  assert.equal(parse({ ...item, ownGoal: true }, "keyEvents").assist, null);
  assert.equal(parse({ ...item, penaltyKick: true }, "keyEvents").assist, null);
});

test("explicit ESPN text assist is parsed without appended event metadata", () => {
  const parse = new Function(schedulerSource + "\nreturn goalPeople;")();
  assert.equal(parse({
    type: { text: "Goal" },
    participants: [{ athlete: { displayName: "Max Mustermann" } }],
    text: "Goal! Max Mustermann. Assisted by Paul Vorlagenmann.",
  }, "keyEvents").assist, "Paul Vorlagenmann");
});
