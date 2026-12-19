import { isTop5WinterResetPaused, isTop5WinterResetRound, TOP5_WINTER_RESET_MESSAGE } from "../src/utils/top5ScheduleGate.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const stripImports = source => source
  .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];/gm, "")
  .replace(/^\s*import\s+[^\n]+from\s*["'][^"']+["'];/gm, "")
  .replace(/\bexport\s+(?=(async\s+)?function|const|let|class)/g, "");

const deadlineSource = stripImports(readFileSync(
  new URL("../src/utils/top5Deadline.js", import.meta.url), "utf8",
));
const gateSource = stripImports(readFileSync(
  new URL("../src/utils/top5ScheduleGate.js", import.meta.url), "utf8",
));

test("official 2026-12-04 weekend starts even when ESPN is unavailable", async () => {
  const gate = new Function(
    "process", "fetch",
    gateSource + "\nreturn shouldStartScheduledTop5Round;",
  )({ env: {} }, async () => { throw new Error("ESPN offline"); });
  const result = await gate(new Date("2026-12-06T05:33:00+01:00"));
  assert.equal(result.ok, true);
  assert.equal(result.shouldStart, true);
  assert.equal(result.fridayKey, "2026-12-04");
  assert.equal(result.reason, "official-bundesliga-matchday-12");
  assert.equal((await gate(new Date("2026-12-11T20:01:00+01:00"))).shouldStart, true);
  const breakResult = await gate(new Date("2026-11-15T12:00:00+01:00"));
  assert.equal(breakResult.shouldStart, false);
  assert.equal(breakResult.reason, "international-break");
});

test("OpenLigaDB verifies other Bundesliga windows when ESPN returns empty games", async () => {
  const calls = [];
  const fakeFetch = async url => {
    const value = String(url);
    calls.push(value);
    return {
      ok: true,
      json: async () => value.includes("openligadb")
        ? [{
          matchDateTime: "2027-01-22T20:30:00",
          team1: { teamName: "Hamburger SV" },
          team2: { teamName: "Schalke 04" },
        }]
        : { events: [] },
    };
  };
  const gate = new Function(
    "process", "fetch", "URL", "AbortController", "setTimeout", "clearTimeout", "Intl",
    gateSource + "\nreturn shouldStartScheduledTop5Round;",
  )({ env: {} }, fakeFetch, URL, AbortController, setTimeout, clearTimeout, Intl);
  const result = await gate(new Date("2027-01-23T12:00:00+01:00"));
  assert.equal(result.ok, true);
  assert.equal(result.shouldStart, true);
  assert.equal(result.reason, "bundesliga-matchday-openligadb");
  assert.ok(calls.some(value => value.includes("/getmatchdata/bl1/2026")));
});

function createFixture() {
  const now = new Date("2026-12-06T05:33:00+01:00");
  let settings = { top5ChannelId: "channel1", lastTop5FridayStartKey: "2026-12-04" };
  let round = {
    id: "old-restored", createdAt: now.toISOString(),
    closedAt: now.toISOString(),
    submissions: Object.fromEntries(Array.from({ length: 13 }, (_, index) => [
      "manager" + index, {
        userId: "manager" + index,
        createdAt: "2026-12-01T20:51:00+01:00",
      },
    ])),
    exemptions: {},
  };
  const messages = new Map();
  let started = 0;
  let resetCount = 0;
  let buttons = 0;
  let discordFailure = false;
  const channel = {
    isTextBased: () => true,
    messages: {
      fetch: async () => {
        if (discordFailure) throw new Error("Discord temporarily unavailable");
        return new Map(messages);
      },
    },
    send: async payload => {
      const id = "message-" + (messages.size + 1);
      const message = {
        id,
        content: payload.content,
        createdTimestamp: now.getTime(),
        createdAt: now,
        author: { id: "bot-id" },
      };
      messages.set(id, message);
      return message;
    },
  };
  const guild = {
    id: "guild1", name: "187 KICKBASEBANDE",
    client: { user: { id: "bot-id" } },
    channels: { fetch: async () => channel },
  };
  const stubs = {
    process: { env: {} }, ACTIVE_MANAGER_TARGET: 13,
    isTop5WinterResetPaused, isTop5WinterResetRound, TOP5_WINTER_RESET_MESSAGE,
    getGuildSettings: () => settings,
    setGuildSettings: (_, changes) => {
      settings = { ...settings, ...changes };
      return true;
    },
    getTop5Round: () => round,
    getManagers: () => [],
    getTop5Submissions: () => [],
    getTop5Exemptions: () => [],
    ensureManagerRosterSnapshot: async () => {},
    recoverKbbStateFromDiscord: async () => ({ ok: true }),
    resetTop5Round: () => {
      resetCount++;
      round = { id: "reset", createdAt: now.toISOString(), submissions: {}, exemptions: {}, closedAt: null };
      return { ok: true };
    },
    cleanupTop5SubmitButtons: async () => {},
    ensureTop5SubmitButton: async () => {
      buttons++;
      return { ok: true };
    },
    startTop5Round: async () => {
      started++;
      round = { id: "current", createdAt: now.toISOString(), closedAt: null, submissions: {}, exemptions: {} };
      await channel.send({ content: "🔄 **Neue Top-5-Runde gestartet.**\n📅 Regulärer Start." });
      return { ok: true };
    },
    closeTop5Round: () => ({}),
    console: { log: () => {}, warn: () => {} },
    Date, Intl,
    setInterval: () => 0,
  };
  const scheduler = new Function(
    ...Object.keys(stubs),
    deadlineSource + "\nreturn { checkRegularRoundStart, isCurrentTop5WindowRound };",
  )(...Object.values(stubs));
  return {
    scheduler, guild, now, messages,
    round: () => round,
    setRound: value => { round = value; },
    started: () => started,
    resetCount: () => resetCount,
    buttons: () => buttons,
    failDiscord: value => { discordFailure = value; },
  };
}

test("a recovered December 1 completion does not suppress the December 4 start", async () => {
  const fixture = createFixture();
  assert.equal(fixture.scheduler.isCurrentTop5WindowRound(fixture.round(), "2026-12-04"), false);
  const first = await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(first.started, true);
  assert.equal(fixture.started(), 1);
  assert.equal(fixture.messages.size, 1);

  const repeated = await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(repeated.reason, "existing-start-recovered");
  assert.equal(fixture.started(), 1);
  assert.equal(fixture.messages.size, 1);
  assert.equal(fixture.buttons(), 1);

  fixture.failDiscord(true);
  const failed = await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(failed.ok, false);
  assert.equal(fixture.started(), 1, "Discord API errors must not reset an existing round");
});

test("a real current submission is preserved if its start marker is missing", async () => {
  const fixture = createFixture();
  const current = {
    id: "real-current", createdAt: fixture.now.toISOString(), closedAt: null,
    submissions: { manager1: { userId: "manager1", createdAt: fixture.now.toISOString() } },
    exemptions: {},
  };
  fixture.setRound(current);
  const result = await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(result.recoveredStartMarker, true);
  assert.equal(fixture.round(), current, "existing submission must not be reset");
  assert.equal(fixture.started(), 0);
  assert.equal(fixture.messages.size, 1);
  assert.equal(fixture.buttons(), 1);
});


test("a completed current-week round is never reopened if its Discord marker vanished", async () => {
  const fixture = createFixture();
  const current = {
    id: "completed-current", createdAt: fixture.now.toISOString(),
    closedAt: fixture.now.toISOString(),
    submissions: {
      manager1: { userId: "manager1", createdAt: fixture.now.toISOString() },
    },
    exemptions: {},
  };
  fixture.setRound(current);
  const result = await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(result.reason, "current-week-already-completed");
  assert.equal(fixture.started(), 0);
  assert.equal(fixture.round(), current);
});

test("a durable Friday marker restores stale local state without sending a second start message", async () => {
  const fixture = createFixture();
  const fridayMarkerTime = new Date("2026-12-04T20:05:00+01:00");
  fixture.messages.set("friday-marker", {
    id: "friday-marker",
    content: "🔄 **Neue Top-5-Runde gestartet.**",
    createdAt: fridayMarkerTime,
    createdTimestamp: fridayMarkerTime.getTime(),
    author: { id: "bot-id" },
  });
  const result = await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(result.reason, "existing-start-recovered");
  assert.equal(fixture.resetCount(), 1);
  assert.equal(fixture.started(), 0);
  assert.equal(fixture.messages.size, 1);
  await fixture.scheduler.checkRegularRoundStart(fixture.guild, fixture.now);
  assert.equal(fixture.resetCount(), 1);
  assert.equal(fixture.started(), 0);
});


test("winter reset skips an already-started December round before Discord recovery", async () => {
  const f = createFixture();
  f.setRound({ id: "dec18", createdAt: "2026-12-18T20:01:00+01:00", closedAt: "2026-12-19T13:00:00+01:00", submissions: { manager: { createdAt: "2026-12-18T21:00:00+01:00" } }, exemptions: {} });
  const result = await f.scheduler.checkRegularRoundStart(f.guild, new Date("2026-12-19T14:00:00+01:00"));
  assert.equal(result.reason, "winter-reset");
  assert.equal(f.started(), 0);
  assert.equal(f.resetCount(), 0);
  assert.equal(f.buttons(), 0);
  assert.ok(f.round().submissions.manager);
});
