import { isTop5WinterResetPaused, isTop5WinterResetRound, TOP5_WINTER_RESET_MESSAGE } from "./top5ScheduleGate.js";
import { ACTIVE_MANAGER_TARGET } from "./activeManagerRoster.js";
import { getGuildSettings, setGuildSettings } from "./guildSettings.js";
import { getManagers } from "./managerStore.js";
import { ensureManagerRosterSnapshot, recoverKbbStateFromDiscord } from "./top5Recovery.js";
import { cleanupTop5SubmitButtons, ensureTop5SubmitButton } from "./top5Button.js";
import { startTop5Round } from "./top5RoundStart.js";
import { closeTop5Round, getTop5Exemptions, getTop5Round, getTop5Submissions, resetTop5Round } from "./top5Store.js";

const DEFAULT_TOP5_CHANNEL_ID = process.env.TOP5_CHANNEL_ID || "1522249357179617331";
const DEFAULT_TARGET = ACTIVE_MANAGER_TARGET;
const TIME_ZONE = "Europe/Berlin";
const WEEKDAY_INDEX = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const DEADLINE_WEEKDAY = "Tue";
const DEADLINE_WEEKDAY_INDEX = WEEKDAY_INDEX[DEADLINE_WEEKDAY];
const ROUND_COMPLETE_HEADING = "## ✅ Top-5-Runde vollständig abgeschlossen";

function berlinParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    weekday: map.weekday,
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
  };
}

function localDateKey(parts) {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function localMinuteKey(parts) {
  return `${localDateKey(parts)}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function addLocalDays(parts, days) {
  const value = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
  };
}

function currentRegularWindowFriday(parts) {
  const index = WEEKDAY_INDEX[parts.weekday];
  if (index === undefined) return null;

  if (parts.weekday === "Fri" && parts.hour < 20) return null;
  if (parts.weekday === "Tue" && parts.hour >= 22) return null;
  if (["Wed", "Thu"].includes(parts.weekday)) return null;

  let daysBack;
  if (parts.weekday === "Fri") daysBack = 0;
  else if (parts.weekday === "Sat") daysBack = 1;
  else if (parts.weekday === "Sun") daysBack = 2;
  else if (parts.weekday === "Mon") daysBack = 3;
  else if (parts.weekday === "Tue") daysBack = 4;
  else return null;

  return addLocalDays(parts, -daysBack);
}

export function getRoundDeadline(guildId) {
  const round = getTop5Round(guildId);
  if (!round?.createdAt || isTop5WinterResetRound(round)) return null;

  const created = berlinParts(new Date(round.createdAt));
  const weekday = WEEKDAY_INDEX[created.weekday] ?? 0;
  let daysUntilDeadline = (DEADLINE_WEEKDAY_INDEX - weekday + 7) % 7;

  if (daysUntilDeadline === 0 && created.hour >= 22) daysUntilDeadline = 7;

  const date = addLocalDays(created, daysUntilDeadline);
  const deadlineParts = { ...date, weekday: DEADLINE_WEEKDAY, hour: 22, minute: 0 };

  return {
    ...deadlineParts,
    key: localMinuteKey(deadlineParts),
    dateKey: localDateKey(deadlineParts),
    label: `${String(deadlineParts.day).padStart(2, "0")}.${String(deadlineParts.month).padStart(2, "0")}.${deadlineParts.year} um 22:00 Uhr`,
  };
}

export function isTop5DeadlinePassed(guildId, now = new Date()) {
  const deadline = getRoundDeadline(guildId);
  if (!deadline) return false;
  return localMinuteKey(berlinParts(now)) >= deadline.key;
}

export function getMissingTop5Managers(guildId, target = DEFAULT_TARGET, now = new Date()) {
  const managers = getManagers(guildId);
  const submissions = getTop5Submissions(guildId);
  const exemptions = getTop5Exemptions(guildId);
  const deadline = getRoundDeadline(guildId);
  const deadlinePassed = isTop5DeadlinePassed(guildId, now);
  const byUser = new Map(submissions.map(entry => [String(entry.userId), entry]));
  const exemptByUser = new Map(exemptions.map(entry => [String(entry.userId), entry]));

  const missing = [];
  const exempted = [];
  const late = [];
  const timely = [];

  for (const manager of managers) {
    const exemption = exemptByUser.get(String(manager.userId));
    if (exemption) {
      exempted.push({ ...manager, exemption });
      continue;
    }
    const submission = byUser.get(String(manager.userId));
    if (!submission) {
      missing.push(manager);
      continue;
    }

    if (deadlinePassed && deadline) {
      const submittedKey = localMinuteKey(berlinParts(new Date(submission.createdAt)));
      if (submittedKey > deadline.key) {
        late.push({ ...manager, submission, submittedKey });
        continue;
      }
    }

    timely.push({ ...manager, submission });
  }

  return {
    managers,
    submissions,
    exempted,
    missing,
    late,
    timely,
    failed: [...missing, ...late],
    untrackedCount: Math.max(0, target - managers.length),
    deadline,
    deadlinePassed,
    target,
    rosterComplete: managers.length === target,
  };
}

function formatSubmissionTime(createdAt) {
  const parts = berlinParts(new Date(createdAt));
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")} Uhr`;
}

function appendRosterWarning(lines, result) {
  if (!result.untrackedCount) return;
  lines.push(
    "",
    `⚠️ **Managerliste unvollständig: ${result.managers.length}/${result.target}.**`,
    `${result.untrackedCount} Teilnehmer ${result.untrackedCount === 1 ? "ist" : "sind"} noch nicht hinterlegt und ${result.untrackedCount === 1 ? "kann" : "können"} deshalb nicht namentlich geprüft werden.`,
  );
}

function appendRoundLifecycle(lines, { automatic = false, resetAfter = false } = {}) {
  if (!automatic) return;
  lines.push(
    "",
    resetAfter
      ? "🔄 Die nächste Top-5-Runde wurde automatisch gestartet."
      : "🔒 Diese Top-5-Runde ist beendet. Die nächste reguläre Runde startet **Freitag um 20:00 Uhr**.",
  );
}

export function buildMissingTop5Message(result, { automatic = false, resetAfter = false } = {}) {
  const heading = automatic ? "## ⏰ Top-5-Abgabefrist beendet" : "## 📋 Top-5-Fristprüfung";

  const eligibleCount = result.managers.length - result.exempted.length;
  const exemptionLines = result.exempted.length
    ? [
        "",
        `🔓 **${result.exempted.length} Manager von der Abgabe befreit:**`,
        ...result.exempted.map(manager => `• <@${manager.userId}> — **${manager.exemption.reason}**`),
      ]
    : [];

  if (!result.failed.length) {
    const lines = [
      heading,
      "",
      result.deadlinePassed && result.deadline
        ? `✅ Alle **${eligibleCount} abgabepflichtigen Manager** haben bis **${result.deadline.label}** rechtzeitig abgegeben.`
        : `✅ Aktuell haben alle **${eligibleCount} abgabepflichtigen Manager** ihre Top-5-Abgabe eingereicht.`,
      ...exemptionLines,
    ];
    appendRosterWarning(lines, result);
    appendRoundLifecycle(lines, { automatic, resetAfter });
    return lines.join("\n");
  }

  const lines = [heading, ""];
  if (result.deadlinePassed && result.deadline) {
    lines.push(`Folgende Manager haben bis **${result.deadline.label}** nicht rechtzeitig abgegeben:`, "");
  } else {
    lines.push("Folgende Manager haben aktuell noch keine Top-5-Abgabe eingereicht:", "");
  }

  let index = 1;
  for (const manager of result.missing) {
    lines.push(`**${index++}.** <@${manager.userId}> — **keine Abgabe**`);
  }
  for (const manager of result.late) {
    lines.push(`**${index++}.** <@${manager.userId}> — **zu spät** (${formatSubmissionTime(manager.submission.createdAt)})`);
  }

  lines.push("", `❌ **${result.failed.length}/${eligibleCount} abgabepflichtigen Manager** haben nicht rechtzeitig abgegeben.`, ...exemptionLines);
  appendRosterWarning(lines, result);
  appendRoundLifecycle(lines, { automatic, resetAfter });
  return lines.join("\n");
}

async function postRoundStartMarker(channel) {
  return channel.send({
    content: "🔄 **Neue Top-5-Runde gestartet.**\nDie nächste Top-5-Abgabe kann ab sofort eingereicht werden.",
    allowedMentions: { parse: [] },
  }).catch(() => null);
}

export async function publishMissingTop5(guild, { automatic = false, resetAfter = false, now = new Date() } = {}) {
  if (isTop5WinterResetPaused(now) || isTop5WinterResetRound(getTop5Round(guild.id))) {
    return { ok: false, skipped: true, error: TOP5_WINTER_RESET_MESSAGE };
  }
  const settings = getGuildSettings(guild.id);
  const target = DEFAULT_TARGET;
  const result = getMissingTop5Managers(guild.id, target, now);
  const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
  const channel = await guild.channels.fetch(channelId).catch(() => null);

  if (!channel?.isTextBased?.()) {
    return { ok: false, error: `Top-5-Channel ${channelId} nicht gefunden oder nicht beschreibbar.`, result };
  }

  const content = buildMissingTop5Message(result, { automatic, resetAfter });
  const message = await channel.send({
    content,
    allowedMentions: { users: result.failed.map(manager => manager.userId), parse: [] },
  }).catch(() => null);

  if (!message) return { ok: false, error: "Fristmeldung konnte nicht gesendet werden.", result };

  if (resetAfter) {
    const reset = resetTop5Round(guild.id, guild.client.user);
    if (!reset.ok) return { ok: false, error: reset.error || "Top-5-Runde konnte nicht zurückgesetzt werden.", result, message };
    await postRoundStartMarker(channel);
    await ensureTop5SubmitButton(guild, { channelId });
  } else if (automatic && result.deadlinePassed) {
    await cleanupTop5SubmitButtons(guild, { channelId }).catch(() => null);
  }

  return { ok: true, result, message };
}

async function hasRoundCompletionMarker(channel, botId) {
  if (!channel?.messages?.fetch) return false;
  const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!recent) return false;

  const botMessages = [...recent.values()]
    .filter(message => message.author?.id === botId)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  let latestStartAt = 0;
  for (const message of botMessages) {
    if (String(message.content || "").includes("Neue Top-5-Runde gestartet")) {
      latestStartAt = Math.max(latestStartAt, message.createdTimestamp || 0);
    }
  }

  return botMessages.some(message => (
    (message.createdTimestamp || 0) >= latestStartAt
    && String(message.content || "").includes(ROUND_COMPLETE_HEADING)
  ));
}

export async function finalizeTop5RoundIfComplete(guild, { now = new Date(), source = "scheduler" } = {}) {
  if (isTop5WinterResetPaused(now) || isTop5WinterResetRound(getTop5Round(guild.id))) return { ok: true, skipped: true, reason: "winter-reset" };
  const target = DEFAULT_TARGET;
  const result = getMissingTop5Managers(guild.id, target, now);
  const submissions = result.submissions;
  const completeCount = submissions.length + result.exempted.length;
  if (result.managers.length !== target || result.missing.length || completeCount !== target) {
    return { ok: true, skipped: true, reason: `incomplete ${completeCount}/${target} (roster ${result.managers.length})` };
  }

  const settings = getGuildSettings(guild.id);
  const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel?.messages?.fetch) {
    return { ok: false, error: `Top-5-Channel ${channelId} nicht lesbar.` };
  }

  await cleanupTop5SubmitButtons(guild, { channelId }).catch(() => null);

  const round = getTop5Round(guild.id);
  if (round?.closedAt) {
    return { ok: true, skipped: true, alreadyClosed: true };
  }

  if (await hasRoundCompletionMarker(channel, guild.client.user?.id)) {
    const closed = closeTop5Round(guild.id, guild.client.user, "complete-recovered");
    return { ok: closed.ok, skipped: true, recoveredClosure: true, error: closed.error || null };
  }

  const lines = [
    ROUND_COMPLETE_HEADING,
    "",
    result.exempted.length
      ? `✅ **${submissions.length} Spielerabgaben + ${result.exempted.length} ${result.exempted.length === 1 ? "Freistellung" : "Freistellungen"} = ${completeCount}/${target} erledigt.**`
      : `✅ **${submissions.length}/${target} Manager** haben ihre Spielerabgabe eingereicht.`,
  ];
  if (result.exempted.length) {
    lines.push(
      "",
      "🔓 **Von der Top-5-Abgabepflicht befreit:**",
      ...result.exempted.map(manager => `• <@${manager.userId}> — **${manager.exemption.reason}**`),
    );
  }

  if (result.late.length) {
    lines.push(
      "",
      `⚠️ **${result.late.length} ${result.late.length === 1 ? "Abgabe war" : "Abgaben waren"} verspätet:**`,
      ...result.late.map(manager => `• <@${manager.userId}> — **${formatSubmissionTime(manager.submission.createdAt)}**`),
      "",
      "**Bereits verhängte Strafen bleiben bestehen** und werden durch die nachträgliche Abgabe nicht aufgehoben.",
    );
  }

  lines.push(
    "",
    "🔒 **Diese Top-5-Runde ist damit endgültig geschlossen.**",
    "📅 Die nächste reguläre Runde startet **Freitag um 20:00 Uhr**.",
  );

  const message = await channel.send({
    content: lines.join("\n"),
    allowedMentions: { parse: [] },
  }).catch(() => null);

  if (!message) return { ok: false, error: "Abschlussmeldung konnte nicht gesendet werden." };

  const closed = closeTop5Round(guild.id, guild.client.user, result.late.length ? "complete-with-late-submission" : "complete");
  if (!closed.ok) {
    return { ok: false, error: closed.error || "Top-5-Runde konnte nicht geschlossen werden.", message };
  }

  console.log(`🔒 Top-5 round finalized for ${guild.name}: ${submissions.length} submissions + ${result.exempted.length} exemptions /${target}, late=${result.late.length}, source=${source}`);
  return { ok: true, closed: true, lateCount: result.late.length, exemptionCount: result.exempted.length, result, message };
}

async function recoverGuild(guild) {
  const settings = getGuildSettings(guild.id);
  const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
  const recovery = await recoverKbbStateFromDiscord(guild, {
    channelId,
    target: DEFAULT_TARGET,
  });

  if (recovery.ok) {
    console.log(`♻️ KBB recovery ${guild.name}: ${recovery.currentSubmissionCount} Abgaben, ${recovery.managerCount}/${recovery.target} Manager`);
  } else {
    console.warn(`⚠️ KBB recovery skipped for ${guild.id}: ${recovery.error}`);
  }
}

async function hasDeadlineMarker(channel, deadlineDateKey, botId) {
  if (!channel?.messages?.fetch) return false;
  const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!recent) return false;

  return [...recent.values()].some(message => {
    if (message.author?.id !== botId) return false;
    if (!String(message.content || "").includes("Top-5-Abgabefrist beendet")) return false;
    const created = berlinParts(message.createdAt || new Date(message.createdTimestamp));
    return localDateKey(created) === deadlineDateKey;
  });
}

async function checkDeadline(guild, now = new Date()) {
  if (isTop5WinterResetPaused(now) || isTop5WinterResetRound(getTop5Round(guild.id))) return;
  if (getTop5Round(guild.id)?.closedAt) return;

  const parts = berlinParts(now);
  const result = getMissingTop5Managers(guild.id, DEFAULT_TARGET, now);
  const deadline = result.deadline;

  if (!deadline || parts.weekday !== DEADLINE_WEEKDAY || parts.hour < 22) return;
  if (localDateKey(parts) !== deadline.dateKey) return;

  const settings = getGuildSettings(guild.id);
  if (settings.lastTop5DeadlineKey === deadline.dateKey) return;

  const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (channel?.isTextBased?.() && await hasDeadlineMarker(channel, deadline.dateKey, guild.client.user?.id)) {
    setGuildSettings(guild.id, {
      lastTop5DeadlineKey: deadline.dateKey,
      lastTop5DeadlineAt: new Date().toISOString(),
    });
    return;
  }

  const published = await publishMissingTop5(guild, { automatic: true, resetAfter: false, now });
  if (!published.ok) {
    console.warn(`⚠️ Top-5 deadline skipped for ${guild.id}: ${published.error}`);
    return;
  }

  setGuildSettings(guild.id, {
    lastTop5DeadlineKey: deadline.dateKey,
    lastTop5DeadlineAt: new Date().toISOString(),
  });
  console.log(`✅ Top-5 deadline posted for ${guild.name} (${guild.id})`);
}

async function hasRegularStartMarker(channel, fridayDateKey, botId) {
  if (!channel?.messages?.fetch) return null;
  let before;
  const start = `${fridayDateKey}T20:00`;
  // Scan multiple pages because the Friday marker may be pushed outside
  // Discord's newest 100 messages by submissions or bot status posts.
  for (let page = 0; page < 5; page++) {
    const batch = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    }).catch(() => null);
    if (!batch) return null; // never equate a Discord error with no start
    if (!batch.size) return false;
    const messages = [...batch.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    for (const message of messages) {
      if (message.author?.id !== botId) continue;
      if (!String(message.content || "").includes("Neue Top-5-Runde gestartet")) continue;
      const created = berlinParts(message.createdAt || new Date(message.createdTimestamp));
      if (localMinuteKey(created) >= start) return true;
    }
    const oldest = messages[messages.length - 1];
    if (!oldest?.id) return false;
    const oldestTime = berlinParts(oldest.createdAt || new Date(oldest.createdTimestamp));
    if (localMinuteKey(oldestTime) < start || batch.size < 100) return false;
    before = oldest.id;
  }
  // With an exceptionally busy channel, do not reset based on absence in
  // a truncated scan. Request operator confirmation instead.
  return null;
}

// The activeRound.createdAt field is NOT sufficient proof of a new round.
// After ephemeral hosting restarts, recovery may synthesize a fresh round
// containing old submissions dated before the Friday window.
export function isCurrentTop5WindowRound(round, fridayDateKey) {
  if (!round || isTop5WinterResetRound(round)) return false;
  const start = `${fridayDateKey}T20:00`;
  const created = new Date(round.createdAt || 0);
  if (!Number.isFinite(created.getTime()) || localMinuteKey(berlinParts(created)) < start) {
    return false;
  }
  const submissions = Object.values(round.submissions || {});
  const exemptions = Object.values(round.exemptions || {});
  const activity = [
    ...submissions.map(entry => entry.createdAt),
    ...exemptions.map(entry => entry.exemptedAt),
  ].filter(Boolean);
  if (!activity.length) return false; // no durable evidence of a current round
  return activity.some(time => {
    const date = new Date(time);
    return Number.isFinite(date.getTime()) && localMinuteKey(berlinParts(date)) >= start;
  });
}

export async function checkRegularRoundStart(guild, now = new Date()) {
  // Before any Discord-marker recovery, invalidate a round that may have
  // already started on 18 Dec. Keep its submissions and market values.
  if (isTop5WinterResetPaused(now)) {
    const round = getTop5Round(guild.id);
    if (isTop5WinterResetRound(round) && !round.closedAt) {
      const closed = closeTop5Round(guild.id, guild.client.user, "winter-reset");
      if (!closed.ok) return closed;
    }
    const settings = getGuildSettings(guild.id);
    const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
    await cleanupTop5SubmitButtons(guild, { channelId }).catch(() => null);
    // Publish a single clarification in the existing Top-5 channel. The
    // marker in Discord survives a hosting restart; do not ping managers.
    if (!settings.top5WinterResetNotice2026) {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (channel?.isTextBased?.() && channel.messages?.fetch) {
        const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
        if (recent) {
          const marker = "KBB_TOP5_WINTER_RESET_2026";
          const found = [...recent.values()].find(m => m.author?.id === guild.client.user?.id && String(m.content || "").includes(marker));
          const notice = found || await channel.send({ content: `## ⏸️ Top-5-Abgabe ausgesetzt\n${TOP5_WINTER_RESET_MESSAGE}\n-# ${marker}`, allowedMentions: { parse: [] } }).catch(() => null);
          if (notice) setGuildSettings(guild.id, { top5WinterResetNotice2026: notice.id });
        }
      }
    }
    return { ok: true, skipped: true, reason: "winter-reset" };
  }
  const parts = berlinParts(now);
  const friday = currentRegularWindowFriday(parts);
  if (!friday) return { ok: true, skipped: true, reason: "outside-window" };

  const fridayDateKey = localDateKey(friday);
  const settings = getGuildSettings(guild.id);
  const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.messages?.fetch) {
    return { ok: false, error: "Top-5-Kanal nicht erreichbar." };
  }

  // Durable Discord markers and local saved state must agree; an old
  // lastTop5FridayStartKey alone never means the current round exists.
  const marker = await hasRegularStartMarker(channel, fridayDateKey, guild.client.user?.id);
  if (marker === null) {
    return { ok: false, error: "Rundenstart konnte wegen Discord-Lesefehler nicht sicher geprüft werden." };
  }
  const round = getTop5Round(guild.id);
  const localIsCurrent = isCurrentTop5WindowRound(round, fridayDateKey);

  if (marker) {
    if (!localIsCurrent && round && (
      round.closedAt || Object.keys(round.submissions || {}).length
      || Object.keys(round.exemptions || {}).length
    )) {
      // A genuine current Friday marker exists, but local state still
      // contains older submissions. Archive it once and restore only the
      // entries after the latest Discord round-start marker.
      const reset = resetTop5Round(guild.id, guild.client.user);
      if (!reset.ok) return reset;
      const recovered = await recoverKbbStateFromDiscord(guild, {
        channelId,
        target: DEFAULT_TARGET,
      });
      if (!recovered.ok) return { ok: false, error: recovered.error || "Abgaben konnten nicht wiederhergestellt werden." };
    }
    const current = getTop5Round(guild.id);
    if (!current?.closedAt) {
      const button = await ensureTop5SubmitButton(guild, { channelId });
      if (!button.ok) return { ok: false, error: button.error };
    }
    setGuildSettings(guild.id, {
      lastTop5FridayStartKey: fridayDateKey,
      lastTop5FridayStartAt: settings.lastTop5FridayStartAt || now.toISOString(),
    });
    return { ok: true, skipped: true, reason: "existing-start-recovered" };
  }

  if (localIsCurrent && round.closedAt) {
    // All current-week managers already finished, but the start marker was
    // removed from Discord. Never reopen a completed round just to repair a
    // missing marker.
    setGuildSettings(guild.id, {
      lastTop5FridayStartKey: fridayDateKey,
      lastTop5FridayStartAt: settings.lastTop5FridayStartAt || now.toISOString(),
    });
    return { ok: true, skipped: true, reason: "current-week-already-completed" };
  }

  if (localIsCurrent && !round.closedAt) {
    // The local round contains genuine post-Friday activity but its marker
    // was deleted or could not be posted. Preserve all submissions and repair
    // only the missing marker and button.
    const markerMessage = await postRoundStartMarker(channel);
    if (!markerMessage) return { ok: false, error: "Fehlende Startmeldung konnte nicht nachgetragen werden." };
    const button = await ensureTop5SubmitButton(guild, { channelId });
    if (!button.ok) return { ok: false, error: button.error };
    setGuildSettings(guild.id, {
      lastTop5FridayStartKey: fridayDateKey,
      lastTop5FridayStartAt: now.toISOString(),
    });
    return { ok: true, recoveredStartMarker: true };
  }

  // A stale local completed round (13/13 from last Tuesday) must be reset
  // for the next confirmed matchday even when rebuilt on Saturday/Sunday.
  // Never count last week's submissions as evidence for this Friday.
  if (settings.lastTop5FridaySkipKey === fridayDateKey
    && settings.lastTop5FridaySkipReason === "international-break") {
    return { ok: true, skipped: true, reason: "confirmed-international-break" };
  }
  const started = await startTop5Round(guild, guild.client.user, {
    source: "scheduled",
    channelId,
    now,
  });

  if (!started.ok) {
    console.warn(`⚠️ Friday Top-5 start failed for ${guild.id}: ${started.error}`);
    return started;
  }
  if (started.skipped) {
    if (started.reason === "international-break") {
      setGuildSettings(guild.id, {
        lastTop5FridaySkipKey: fridayDateKey,
        lastTop5FridaySkipReason: "international-break",
      });
    }
    return started;
  }

  setGuildSettings(guild.id, {
    lastTop5FridayStartKey: fridayDateKey,
    lastTop5FridayStartAt: now.toISOString(),
  });
  console.log(`✅ Top-5 round started for ${guild.name} (${guild.id}) — Friday window ${fridayDateKey}`);
  return { ok: true, started: true, fridayDateKey };
}

async function cleanupOutsideRegularWindow(guild, now = new Date()) {
  const parts = berlinParts(now);
  if (currentRegularWindowFriday(parts) && !isTop5WinterResetPaused(now)) return;

  const settings = getGuildSettings(guild.id);
  const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
  await cleanupTop5SubmitButtons(guild, { channelId }).catch(() => null);
}

export function startTop5DeadlineScheduler(client) {
  const run = async () => {
    for (const guild of client.guilds.cache.values()) {
      const settings = getGuildSettings(guild.id);
      const channelId = settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;

      await ensureManagerRosterSnapshot(guild, {
        channelId,
        target: DEFAULT_TARGET,
      }).catch(err => {
        console.error(`❌ Manager snapshot failed for ${guild.id}:`, err?.message || err);
      });

      await finalizeTop5RoundIfComplete(guild, { source: "scheduler" }).catch(err => {
        console.error(`❌ Top-5 finalization failed for ${guild.id}:`, err?.message || err);
      });

      await checkDeadline(guild).catch(err => {
        console.error(`❌ Top-5 deadline check failed for ${guild.id}:`, err?.message || err);
      });

      await checkRegularRoundStart(guild).catch(err => {
        console.error(`❌ Top-5 Friday start failed for ${guild.id}:`, err?.message || err);
      });
    }
  };

  const initialize = async () => {
    for (const guild of client.guilds.cache.values()) {
      await recoverGuild(guild).catch(err => {
        console.error(`❌ KBB recovery failed for ${guild.id}:`, err?.message || err);
      });
      await finalizeTop5RoundIfComplete(guild, { source: "recovery" }).catch(err => {
        console.error(`❌ Top-5 recovery finalization failed for ${guild.id}:`, err?.message || err);
      });
      await cleanupOutsideRegularWindow(guild).catch(() => null);
    }
    await run();
  };

  initialize().catch(() => null);
  return setInterval(() => run().catch(() => null), 60_000);
}

