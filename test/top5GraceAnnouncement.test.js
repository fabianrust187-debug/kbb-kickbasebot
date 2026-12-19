import { isTop5WinterResetPaused, isTop5WinterResetRound, isTop5WinterResetDeadline, TOP5_WINTER_RESET_MESSAGE } from "../src/utils/top5ScheduleGate.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTop5SubmissionMessage, parseTop5ExemptionMessage } from "../src/utils/top5Recovery.js";

const source = readFileSync(
  new URL("../src/utils/top5GraceAnnouncement.js", import.meta.url), "utf8",
).replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];/gm, "")
  .replace(/\bexport\s+(?=(async\s+)?function|const|let|class)/g, "");

class MockDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : ["2026-12-09T03:39:00+01:00"]));
  }
  static now() { return new Date("2026-12-09T03:39:00+01:00").getTime(); }
}

class Row {
  constructor() { this.components = []; }
  addComponents(...components) { this.components.push(...components); return this; }
}
class Button {
  setCustomId(value) { this.customId = value; return this; }
  setEmoji(value) { this.emoji = value; return this; }
  setLabel(value) { this.label = value; return this; }
  setStyle(value) { this.style = value; return this; }
}

const kas = { userId: "111111111111111111", username: "Kas123" };
const kug = {
  userId: "222222222222222222", username: "Kuguzer",
  submission: { playerName: "Nathan Tella", createdAt: "2026-12-08T22:15:00+01:00" },
};
const deadline = { dateKey: "2026-12-08", label: "08.12.2026 um 22:00 Uhr" };

function fixture() {
  const state = {
    deadline, deadlinePassed: true,
    failed: [kas, kug], missing: [kas], late: [kug],
    managers: Array.from({ length: 13 }, (_, i) => ({ userId: "manager" + i })),
    rosterComplete: true,
  };
  const round = { id: "round-current", createdAt: "2026-12-04T20:01:00+01:00" };
  const messages = new Map(), announcements = [], controls = [], updates = [], replies = [];
  const announceChannel = {
    id: "announce", name: "✅・ankündigungen", isTextBased: () => true,
    messages: { fetch: async () => new Map([...messages].filter(([, m]) => m.channel === "announce")) },
    send: async payload => {
      const id = "a" + (announcements.length + 1);
      const message = {
        id, channel: "announce", author: { id: "bot-id" },
        createdTimestamp: MockDate.now(), content: payload.content,
        async edit(data) { this.content = data.content; updates.push(data); },
      };
      messages.set(id, message);
      announcements.push(payload);
      return { id, url: "https://discord.test/" + id };
    },
  };
  const top5Channel = {
    id: "top5", name: "top5-abgabe", isTextBased: () => true,
    messages: { fetch: async () => new Map([...messages].filter(([, m]) => m.channel === "top5")) },
    send: async payload => {
      const id = "t" + (controls.length + 1);
      messages.set(id, {
        id, channel: "top5", createdTimestamp: MockDate.now(),
        author: { id: "bot-id" }, content: payload.content, components: payload.components,
      });
      controls.push(payload);
      return { id };
    },
  };
  const channels = new Map([["announce", announceChannel], ["top5", top5Channel]]);
  const guild = {
    id: "guild-id", client: { user: { id: "bot-id" } },
    channels: { cache: channels, fetch: async id => channels.get(id) },
  };
  const permissions = { has: () => true };
  const interaction = {
    isButton: () => true,
    customId: "kbb_top5_grace_announce:2026-12-08",
    guild, guildId: guild.id, channelId: "top5", memberPermissions: permissions,
    deferReply: async () => { replies.push("deferred"); },
    editReply: async content => { replies.push(content); },
    reply: async content => { replies.push(content); },
  };
  const injected = {
    ActionRowBuilder: Row, ButtonBuilder: Button, ButtonStyle: { Danger: 4 },
    PermissionFlagsBits: { Administrator: 8, ManageGuild: 32 },
    getGuildSettings: () => ({ top5ChannelId: "top5", announcementChannelId: "announce" }),
    getMissingTop5Managers: () => state,
    getManagers: () => state.managers,
    parseTop5SubmissionMessage,
    parseTop5ExemptionMessage,
    getTop5Round: () => round,
    ACTIVE_MANAGER_TARGET: 13,
    isTop5WinterResetPaused, isTop5WinterResetRound, isTop5WinterResetDeadline, TOP5_WINTER_RESET_MESSAGE,
    process: { env: {} }, Date: MockDate, Intl,
    setTimeout, setInterval,
    console: { log: () => {}, warn: () => {}, error: () => {} },
  };
  const api = new Function(
    ...Object.keys(injected),
    source + "\nreturn { top5NextDayDeadline, top5HasPreviousPenalty, buildTop5GraceAnnouncement, ensureTop5GraceAnnouncementButton, handleTop5GraceAnnouncementButton, recoverTop5GraceSnapshotFromDiscord, repairPublishedTop5GraceAnnouncement };",
  )(...Object.values(injected));
  return { api, state, guild, interaction, permissions, announcements, controls, messages, replies, updates };
}

test("grace deadline is the following Wednesday at 22:00 Europe/Berlin", () => {
  const { api } = fixture();
  const grace = api.top5NextDayDeadline(deadline);
  assert.equal(grace.key, "2026-12-09");
  assert.equal(grace.label, "09.12.2026 um 22:00 Uhr");
  assert.equal(new Date(grace.unix * 1000).toISOString(), "2026-12-09T21:00:00.000Z");
  const summer = api.top5NextDayDeadline({ dateKey: "2026-09-15" });
  assert.equal(new Date(summer.unix * 1000).toISOString(), "2026-09-16T20:00:00.000Z");
});

test("repeat penalty uses confirmed past announcement or known Kas123 violation", () => {
  const { api } = fixture();
  assert.equal(api.top5HasPreviousPenalty(kas, [], deadline.dateKey), true);
  assert.equal(api.top5HasPreviousPenalty(kug, [], deadline.dateKey), false);
  assert.equal(api.top5HasPreviousPenalty(kug, [{
    content: "⚠️ Top-5-Verstoß – Nachfrist <@222222222222222222> Strafe 2.000.000 €",
    createdTimestamp: Date.parse("2026-10-06T22:30:00+02:00"),
  }], deadline.dateKey), true);
  assert.equal(api.top5HasPreviousPenalty(kug, [{
    content: "⚠️ Top-5-Verstoß – Nachfrist <@222222222222222222> Strafe 2.000.000 €",
    createdTimestamp: Date.parse("2026-12-09T00:00:00+01:00"),
  }], deadline.dateKey), false);
});

test("admin control posts exactly one announcement with Kas123 3m, first offense 2m, no second submission for late users", async () => {
  const f = fixture();
  const first = await f.api.ensureTop5GraceAnnouncementButton(f.guild);
  const next = await f.api.ensureTop5GraceAnnouncementButton(f.guild);
  assert.equal(first.created, true);
  assert.equal(next.cached, true);
  assert.equal(f.controls.length, 1);
  assert.equal(f.controls[0].components[0].components[0].customId,
    "kbb_top5_grace_announce:2026-12-08");

  assert.equal(await f.api.handleTop5GraceAnnouncementButton(f.interaction), true);
  assert.equal(f.announcements.length, 1);
  const post = f.announcements[0];
  assert.match(post.content, /<@111111111111111111> — \*\*3\.000\.000 €\*\*/);
  assert.match(post.content, /<@222222222222222222> — \*\*2\.000\.000 €\*\*/);
  assert.match(post.content, /Nachfrist: 09\.12\.2026 um 22:00 Uhr/);
  assert.match(post.content, /Nathan Tella.*nachgereicht/);
  assert.match(post.content, /keine zweite Abgabe erforderlich/);
  assert.match(post.content, /KBB_TOP5_NACHFRIST:guild-id:2026-12-08/);
  assert.deepEqual(post.allowedMentions, {
    parse: ["everyone"],
    users: [kas.userId, kug.userId],
  });

  // A repeated admin click cannot send a second @everyone.
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 1);
  assert.equal(f.updates.length, 0);

  // If a missing manager submits later, edit only the original notice.
  f.state.missing = [];
  f.state.late = [kug, { ...kas, submission: { playerName: "Test", createdAt: "2026-12-09T09:00:00+01:00" } }];
  f.state.failed = [...f.state.late];
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 1);
  assert.equal(f.updates.length, 1);
  assert.deepEqual(f.updates[0].allowedMentions, { parse: [] });
});

test("users without admin or Manage Guild permission cannot publish", async () => {
  const f = fixture();
  f.permissions.has = () => false;
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 0);
  assert.match(String(f.replies[0].content), /Nur die Ligaleitung/);
});


test("a button created for Dec 8 remains valid after local state is restored with a Dec 15 deadline", async () => {
  const f = fixture();
  f.state.managers = [
    kas, kug,
    ...Array.from({ length: 11 }, (_, i) => ({ userId: String(333333333333333300n + BigInt(i)), username: "manager" + i })),
  ];
  const created = await f.api.ensureTop5GraceAnnouncementButton(f.guild);
  assert.equal(created.created, true);
  const control = f.messages.get(created.messageId);
  f.interaction.message = {
    ...control,
    createdTimestamp: Date.parse("2026-12-09T03:38:00+01:00"),
    components: control.components,
  };
  const botAuthor = { id: "bot-id" };
  function add(id, time, content) {
    f.messages.set(id, {
      id, channel: "top5",
      createdTimestamp: Date.parse(time),
      createdAt: new Date(time), author: botAuthor, content,
    });
  }
  add("start", "2026-12-04T20:01:00+01:00", "🔄 **Neue Top-5-Runde gestartet.**");
  for (const [i, manager] of f.state.managers.slice(2).entries()) {
    add("ontime" + i, "2026-12-07T18:00:00+01:00",
      "Manager: <@" + manager.userId + "> hat **Beispielspieler " + i + "** abgegeben. • MW: 10.000.000 €");
  }
  add("late", "2026-12-08T22:15:00+01:00",
    "Manager: <@" + kug.userId + "> hat **Nathan Tella** abgegeben. • MW: 8.238.165 €");
  add("deadline", "2026-12-08T22:00:00+01:00",
    "⏰ Top-5-Abgabefrist beendet\nFolgende Manager haben bis 08.12.2026 um 22:00 Uhr nicht abgegeben.");

  // Ephemeral Discloud state was restored or changed after showing the button:
  // getRoundDeadline derives the *wrong* Tuesday from the new createdAt.
  f.state.deadline = { dateKey: "2026-12-15", label: "15.12.2026 um 22:00 Uhr" };
  f.state.deadlinePassed = false;
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);

  assert.equal(f.announcements.length, 1, "same valid button must still create one announcement");
  const content = f.announcements[0].content;
  assert.match(content, /08\.12\.2026 um 22:00 Uhr/);
  assert.match(content, /Nachfrist: 09\.12\.2026 um 22:00 Uhr/);
  assert.match(content, /Betroffene Manager:\*\* 2\/13/);
  assert.match(content, /<@111111111111111111> — \*\*3\.000\.000 €\*\*/);
  assert.match(content, /<@222222222222222222> — \*\*2\.000\.000 €\*\*/);
  assert.match(content, /Nathan Tella/);
  assert.equal((content.match(/noch keine Abgabe/g) || []).length, 1, "only Kas123 still has to submit");
  assert.doesNotMatch(content, /15\.12\.2026/);
  assert.deepEqual(f.announcements[0].allowedMentions, {
    parse: ["everyone"], users: [kas.userId, kug.userId],
  });
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 1, "repeated click must not send a second @everyone");
});

test("recovery refuses forged, expired or unverified control instead of guessing penalties", async () => {
  const f = fixture();
  f.state.deadline = { dateKey: "2026-12-15", label: "15.12.2026 um 22:00 Uhr" };
  f.state.deadlinePassed = false;
  const recovered = await f.api.recoverTop5GraceSnapshotFromDiscord(f.interaction, "2026-12-08",
    new Date("2026-12-09T03:39:00+01:00"));
  assert.equal(recovered.ok, false, "an interaction without a genuine Bot message cannot be trusted");
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 0);
  assert.match(f.replies.at(-1), /Nachfrist nicht freigegeben/);
});


test("an older deadline button cannot announce after a newer round has started", async () => {
  const f = fixture();
  f.state.deadline = { dateKey: "2026-12-15", label: "15.12.2026 um 22:00 Uhr" };
  f.state.deadlinePassed = false;
  f.state.managers = [
    kas, kug,
    ...Array.from({ length: 11 }, (_, i) => ({ userId: String(333333333333333300n + BigInt(i)), username: "manager" + i })),
  ];
  f.interaction.message = {
    author: { id: "bot-id" },
    createdTimestamp: Date.parse("2026-12-09T01:00:00+01:00"),
    components: [{ components: [{ customId: "kbb_top5_grace_announce:2026-12-08" }] }],
  };
  f.messages.set("new-round", {
    id: "new-round",
    channel: "top5",
    author: { id: "bot-id" },
    content: "🔄 **Neue Top-5-Runde gestartet.**",
    createdTimestamp: Date.parse("2026-12-09T02:00:00+01:00"),
  });
  const result = await f.api.recoverTop5GraceSnapshotFromDiscord(
    f.interaction, "2026-12-08", new Date("2026-12-09T03:39:00+01:00"),
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /andere Top-5-Runde/);
  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 0, "expired controls must never send @everyone");
});


test("Dec 9 published notice is edited in place when Kas123 has a Discord nickname but no saved username", async () => {
  const f = fixture();
  f.guild.members = {
    fetch: async id => ({
      user: {
        id,
        username: id === kas.userId ? "another-account-name" : "another-user",
        globalName: id === kas.userId ? "Kas123" : "Kuguzer",
      },
      nickname: id === kas.userId ? "Kas123" : "Kuguzer",
      displayName: id === kas.userId ? "Kas123" : "Kuguzer",
    }),
  };
  // The actual, existing message is owned by the bot; the raw Discord message
  // has stable mention IDs but not a stored username in the local manager list.
  const postedId = "actual-notice";
  f.messages.set(postedId, {
    id: postedId,
    channel: "announce",
    author: { id: "bot-id" },
    createdTimestamp: Date.parse("2026-12-09T03:50:00+01:00"),
    content: [
      "@everyone",
      "",
      "## ⚠️ Top-5-Verstoß – Nachfrist",
      "**Reguläre Frist:** 08.12.2026 um 22:00 Uhr",
      "### 💸 Strafen",
      "• <@" + kas.userId + "> — **2.000.000 €** (Erstverstoß)",
      "• <@" + kug.userId + "> — **2.000.000 €** (Erstverstoß)",
      "Kuguzer hat Nathan Tella verspätet nachgereicht.",
      "-# KBB_TOP5_NACHFRIST:guild-id:2026-12-08",
    ].join("\n"),
    async edit(update) {
      this.content = update.content;
      f.updates.push(update);
    },
  });
  const result = await f.api.repairPublishedTop5GraceAnnouncement(
    f.guild, new Date("2026-12-09T04:05:00+01:00"),
  );
  assert.equal(result.ok, true);
  assert.equal(result.corrected, 1);
  assert.equal(result.messageId, postedId);
  assert.equal(f.announcements.length, 0, "no new message may be posted");
  assert.equal(f.updates.length, 1);
  assert.deepEqual(f.updates[0].allowedMentions, { parse: [] });
  assert.match(f.updates[0].content, new RegExp("<@" + kas.userId + "> — \\*\\*3\\.000\\.000 €\\*\\* \\(Wiederholungsverstoß\\)"));
  assert.match(f.updates[0].content, new RegExp("<@" + kug.userId + "> — \\*\\*2\\.000\\.000 €\\*\\* \\(Erstverstoß\\)"));
  assert.equal(f.messages.get(postedId).content.includes("@everyone"), true, "existing announcement is retained");
  const second = await f.api.repairPublishedTop5GraceAnnouncement(
    f.guild, new Date("2026-12-09T04:06:00+01:00"),
  );
  assert.equal(second.skipped, true);
  assert.equal(f.updates.length, 1, "same message should not be edited twice");
});

test("repeat penalty can be resolved by a verified historical mention even without nickname", () => {
  const f = fixture();
  const managerWithoutName = { userId: kas.userId };
  const oldNotice = {
    content: "⚠️ Top-5-Verstoß – Nachfrist\n<@" + kas.userId + "> hat eine Strafe von 2.000.000 € erhalten.",
    createdTimestamp: Date.parse("2026-11-03T22:27:00+01:00"),
  };
  assert.equal(f.api.top5HasPreviousPenalty(managerWithoutName, [oldNotice], "2026-12-08"), true);
});


test("deleted incorrect announcement: re-click publishes a new 3m Kas123 fine using live Discord membership", async () => {
  const f = fixture();
  f.state.missing = [{ userId: kas.userId }];
  f.state.late = [{ userId: kug.userId, submission: kug.submission }];
  f.state.failed = [...f.state.missing, ...f.state.late];
  f.guild.members = {
    fetch: async id => ({
      user: { username: id === kas.userId ? "changed-handle" : "other-handle" },
      displayName: id === kas.userId ? "Kas123" : "Kuguzer",
      nickname: id === kas.userId ? "Kas123" : "Kuguzer",
    }),
  };
  // No current bot notice exists in #ankündigungen, because it was deleted.
  // The November moderation notice remains available as historical evidence.
  f.messages.set("historical-Nov-3", {
    id: "historical-Nov-3", channel: "announce",
    author: { id: "moderator" },
    createdTimestamp: Date.parse("2026-11-03T22:27:00+01:00"),
    content: "⚠️ Top-5-Verstoß – Nachfrist\n<@" + kas.userId + "> bekam eine Strafe von 2.000.000 €",
  });
  const result = await f.api.repairPublishedTop5GraceAnnouncement(
    f.guild, new Date("2026-12-09T03:50:00+01:00"),
  );
  assert.equal(result.ok, true);
  assert.equal(result.reason, "notice-deleted-use-admin-button");
  assert.equal(f.announcements.length, 0, "background repair never posts a notification");

  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 1, "manual admin click should publish once");
  assert.match(f.announcements[0].content,
    /<@111111111111111111> — \*\*3\.000\.000 €\*\* \(Wiederholungsverstoß\)/);
  assert.match(f.announcements[0].content,
    /<@222222222222222222> — \*\*2\.000\.000 €\*\* \(Erstverstoß\)/);
  assert.match(f.announcements[0].content, /Nachfrist: 09\.12\.2026 um 22:00 Uhr/);
  assert.deepEqual(f.announcements[0].allowedMentions, {
    parse: ["everyone"], users: [kas.userId, kug.userId],
  });

  await f.api.handleTop5GraceAnnouncementButton(f.interaction);
  assert.equal(f.announcements.length, 1, "a second click must never re-ping @everyone");
});

