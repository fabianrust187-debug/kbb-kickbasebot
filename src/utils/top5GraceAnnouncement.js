import { isTop5WinterResetPaused, isTop5WinterResetRound, isTop5WinterResetDeadline, TOP5_WINTER_RESET_MESSAGE } from "./top5ScheduleGate.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } from "discord.js";
import { getGuildSettings } from "./guildSettings.js";
import { getMissingTop5Managers } from "./top5Deadline.js";
import { getTop5Round } from "./top5Store.js";
import { getManagers } from "./managerStore.js";
import { parseTop5SubmissionMessage, parseTop5ExemptionMessage } from "./top5Recovery.js";
import { ACTIVE_MANAGER_TARGET } from "./activeManagerRoster.js";

const PREFIX = "kbb_top5_grace_announce:";
const MARKER = "KBB_TOP5_NACHFRIST:";
const DEFAULT_CHANNEL_ID = process.env.TOP5_CHANNEL_ID || "1522249357179617331";
const TIMEZONE = "Europe/Berlin";
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const lastChecked = new Map();
const publishing = new Set();

// Prior violation was explicitly documented in the announcement dated 03.11.2026.
// Historical Discord announcements are searched by stable user ID for all managers.
// This seed covers the documented case if old message history was edited or moved.
const DOCUMENTED_PREVIOUS_USERNAMES = new Set(["kas123"]);
const KNOWN_LEGACY_PENALTY_DATE = "2026-11-03";
const AUTO_REPAIR_DATE = "2026-12-08";
const repairedAnnouncements = new Set();

function normalizedAlias(value) {
  return String(value || "").trim().toLowerCase().replace(/^@/, "");
}

async function resolveManagerAliases(guild, manager) {
  const names = [manager.username, manager.userTag, ...(manager.aliases || [])]
    .map(normalizedAlias).filter(Boolean);
  if (!manager.userId || !guild?.members?.fetch) return { ...manager, aliases: names };
  try {
    const member = await guild.members.fetch(String(manager.userId));
    names.push(
      member?.user?.username,
      member?.user?.globalName,
      member?.displayName,
      member?.nickname,
      member?.user?.tag,
    );
  } catch {
    // Historical mentions may still establish a previous penalty if member
    // resolution is temporarily unavailable.
  }
  return { ...manager, aliases: [...new Set(names.map(normalizedAlias).filter(Boolean))] };
}

async function resolvePriorPenaltyIds(guild, offenders, history, dateKey) {
  const ids = await Promise.all(offenders.map(async manager => {
    const enriched = await resolveManagerAliases(guild, manager);
    return top5HasPreviousPenalty(enriched, history, dateKey)
      ? String(manager.userId) : null;
  }));
  return new Set(ids.filter(Boolean));
}


function berlinParts(date) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map(part => [part.type, part.value]));
  return {
    year: Number(values.year), month: Number(values.month), day: Number(values.day),
    hour: Number(values.hour), minute: Number(values.minute),
  };
}

function berlinToUnix(year, month, day, hour = 22) {
  const naive = Date.UTC(year, month - 1, day, hour, 0);
  const local = berlinParts(new Date(naive));
  const localEpoch = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const unix = Math.floor((naive - (localEpoch - naive)) / 1000);
  const verified = berlinParts(new Date(unix * 1000));
  if (verified.year !== year || verified.month !== month || verified.day !== day || verified.hour !== hour) {
    throw new Error("Die Berliner Ortszeit konnte nicht zuverlässig berechnet werden.");
  }
  return unix;
}

export function top5NextDayDeadline(deadline) {
  if (!deadline?.dateKey) return null;
  const [year, month, day] = deadline.dateKey.split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const y = next.getUTCFullYear(), m = next.getUTCMonth() + 1, d = next.getUTCDate();
  const unix = berlinToUnix(y, m, d);
  return {
    unix,
    key: [y, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-"),
    label: [String(d).padStart(2, "0"), String(m).padStart(2, "0"), String(y)].join(".") + " um 22:00 Uhr",
  };
}

function prettyTimestamp(date) {
  const parts = berlinParts(new Date(date));
  return [String(parts.day).padStart(2, "0"), String(parts.month).padStart(2, "0"), parts.year].join(".")
    + " um " + String(parts.hour).padStart(2, "0") + ":" + String(parts.minute).padStart(2, "0") + " Uhr";
}

function marker(guildId, dateKey) {
  return MARKER + guildId + ":" + dateKey;
}

function isOldGraceDeadline(deadline, now) {
  const grace = top5NextDayDeadline(deadline);
  // Current round is replaced by the next Friday 20:00; do not offer
  // its old button after that, including after a missed scheduler restart.
  return !grace || now.getTime() >= (grace.unix + 46 * 3600) * 1000;
}

function buttonRow(dateKey) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(PREFIX + dateKey)
      .setEmoji("⚠️")
      .setLabel("Nachfrist-Ankündigung erstellen")
      .setStyle(ButtonStyle.Danger),
  )];
}

function findAnnouncementChannelId(guild) {
  const configured = getGuildSettings(guild.id).announcementChannelId;
  if (configured) return configured;
  const matches = [...(guild.channels.cache?.values?.() || [])]
    .filter(ch => String(ch.name || "").toLowerCase().replace(/[^a-zäöüß]/g, "") === "ankündigungen");
  return matches.length === 1 ? matches[0].id : null;
}

async function fetchMessageHistory(channel, { after = null, maxPages = 8 } = {}) {
  if (!channel?.messages?.fetch) throw new Error("Discord-Nachrichtenverlauf nicht lesbar.");
  let before;
  const messages = [];
  for (let page = 0; page < maxPages; page++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    const sorted = [...batch.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    messages.push(...sorted);
    if (batch.size < 100) return messages;
    const oldest = sorted.at(-1);
    if (!oldest?.id) throw new Error("Discord-Verlauf nicht vollständig lesbar.");
    if (after && oldest.createdTimestamp < after) return messages;
    before = oldest.id;
  }
  throw new Error("Discord-Verlauf übersteigt den sicheren Prüfumfang; eine doppelte Ankündigung wird vorsorglich verhindert.");
}

export function top5HasPreviousPenalty(manager, messages, deadlineDateKey) {
  const id = String(manager.userId || "");
  const verifiedDeadline = deadlineForDateKey(deadlineDateKey);
  const earlierThan = verifiedDeadline ? verifiedDeadline.deadlineUnix * 1000 : 0;
  const aliases = [manager.username, manager.userTag, ...(manager.aliases || [])]
    .map(normalizedAlias).filter(Boolean);
  if (deadlineDateKey > KNOWN_LEGACY_PENALTY_DATE
      && aliases.some(alias => DOCUMENTED_PREVIOUS_USERNAMES.has(alias))) return true;
  if (!/^\d{16,22}$/.test(id)) return false;
  const mention = new RegExp("<@!?" + id + ">");
  return messages.some(m => {
    const text = String(m.content || "");
    return (m.createdTimestamp || 0) < earlierThan
      && mention.test(text)
      && /top[\s-]*5/i.test(text)
      && /verstoß|verstoss|nachfrist|strafe/i.test(text)
      && /strafe|2\.000\.000|3\.000\.000/i.test(text);
  });
}

function protectedPlayerName(input) {
  return String(input || "Spieler").replace(/([*_~>|\\])/g, "\\$1").slice(0, 100);
}

export function buildTop5GraceAnnouncement(result, guildId, top5ChannelId, previousOffenders, now = new Date()) {
  const grace = top5NextDayDeadline(result.deadline);
  if (!grace) throw new Error("Top-5-Abgabefrist ist unbekannt.");
  const offenders = [...result.missing, ...result.late];
  const users = [...new Set(offenders.map(m => String(m.userId)).filter(id => /^\d{16,22}$/.test(id)))];
  const lines = [
    "@everyone",
    "",
    "## ⚠️ Top-5-Verstoß – Nachfrist",
    "",
    "**Reguläre Frist:** " + result.deadline.label,
    "**Betroffene Manager:** " + offenders.length + "/" + result.managers.length,
    "",
    "### 💸 Strafen",
  ];
  for (const offender of offenders) {
    const repeated = previousOffenders.has(String(offender.userId));
    lines.push("• <@" + offender.userId + "> — **" + (repeated ? "3.000.000 €" : "2.000.000 €")
      + "** (" + (repeated ? "Wiederholungsverstoß" : "Erstverstoß") + ")");
  }
  lines.push("", "Die Geldstrafen werden von der Ligaleitung in KICKBASE umgesetzt; die Discord-Meldung zieht kein Geld automatisch ab.");
  if (result.missing.length) {
    lines.push(
      "",
      "### ❌ Spielerabgabe weiterhin ausstehend",
      ...result.missing.map(m => "• <@" + m.userId + "> — **noch keine Abgabe**"),
      "",
      now.getTime() < grace.unix * 1000
        ? "⏰ **Nachfrist: " + grace.label + "** (<t:" + grace.unix + ":F>)"
        : "⌛ **Nachfrist abgelaufen: " + grace.label + "** (<t:" + grace.unix + ":F>)",
      "Bitte einen Spieler aus eurer Top 5 abgeben und in <#" + top5ChannelId + "> über den Button **Spieler abgeben** eintragen.",
    );
  }
  if (result.late.length) {
    lines.push(
      "",
      "### ✅ Verspätet eingetragen – keine zweite Abgabe erforderlich",
      ...result.late.map(m => "• <@" + m.userId + "> — **" + protectedPlayerName(m.submission.playerName)
        + "** (nachgereicht am " + prettyTimestamp(m.submission.createdAt) + ")"),
    );
  }
  lines.push(
    "",
    "**Eine verspätete Nachreichung hebt die entstandene Strafe nicht auf.**",
    "",
    "-# " + marker(guildId, result.deadline.dateKey),
  );
  return { content: lines.join("\n"), users, grace };
}

export async function ensureTop5GraceAnnouncementButton(guild, now = new Date()) {
  const round = getTop5Round(guild.id);
  if (isTop5WinterResetPaused(now) || isTop5WinterResetRound(round)) return { ok: true, skipped: true, reason: "winter-reset" };
  if (!round) return { ok: true, skipped: true, reason: "no-round" };
  const state = getMissingTop5Managers(guild.id, ACTIVE_MANAGER_TARGET, now);
  if (!state.deadlinePassed || !state.failed.length || !state.rosterComplete
    || isOldGraceDeadline(state.deadline, now)) return { ok: true, skipped: true };
  const last = lastChecked.get(guild.id);
  if (last?.key === state.deadline.dateKey && now.getTime() - last.time < CHECK_INTERVAL_MS) {
    return { ok: true, skipped: true, cached: true };
  }
  const settings = getGuildSettings(guild.id);
  const channelId = settings.top5ChannelId || DEFAULT_CHANNEL_ID;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.messages?.fetch) {
    return { ok: false, error: "Top-5-Kanal nicht erreichbar." };
  }
  try {
    const recent = await fetchMessageHistory(channel, { after: new Date(state.deadline.dateKey + "T00:00:00Z").getTime() });
    const customId = PREFIX + state.deadline.dateKey;
    const existing = recent.find(m => m.author?.id === guild.client.user?.id
      && m.components?.some(row => row.components?.some(comp => comp.customId === customId)));
    if (!existing) {
      const sent = await channel.send({
        content: [
          "## ⚠️ Top-5-Nachfrist – Ligaleitung",
          "**" + state.failed.length + " Manager** haben die Frist vom **" + state.deadline.label + "** versäumt.",
          "Der Button erstellt die aktualisierte Bekanntmachung mit individuellen Strafen in **#ankündigungen**.",
          "Nur **Administratoren** bzw. Nutzer mit **Server verwalten** dürfen diesen Button verwenden.",
        ].join("\n"),
        components: buttonRow(state.deadline.dateKey),
        allowedMentions: { parse: [] },
      });
      lastChecked.set(guild.id, { key: state.deadline.dateKey, time: now.getTime() });
      return { ok: true, created: true, messageId: sent.id };
    }
    lastChecked.set(guild.id, { key: state.deadline.dateKey, time: now.getTime() });
    return { ok: true, created: false, messageId: existing.id };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}


function deadlineForDateKey(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey || "")) return null;
  const [year, month, day] = dateKey.split("-").map(Number);
  const localDate = new Date(Date.UTC(year, month - 1, day));
  if (!Number.isFinite(localDate.getTime()) || localDate.getUTCFullYear() !== year
      || localDate.getUTCMonth() + 1 !== month || localDate.getUTCDate() !== day
      || localDate.getUTCDay() !== 2) return null;
  const friday = new Date(Date.UTC(year, month - 1, day - 4));
  return {
    dateKey,
    key: dateKey + "T22:00",
    label: String(day).padStart(2, "0") + "." + String(month).padStart(2, "0") + "." + year + " um 22:00 Uhr",
    deadlineUnix: berlinToUnix(year, month, day),
    fridayUnix: berlinToUnix(friday.getUTCFullYear(), friday.getUTCMonth() + 1, friday.getUTCDate(), 20),
  };
}

// A Discord recovery can re-create activeRound.createdAt with the restart time.
// The button's Tuesday date, by contrast, was written to Discord before any
// subsequent local state change. Reconstruct the verified *same* round from
// canonical messages rather than trusting a transient reconstructed createdAt.
export async function recoverTop5GraceSnapshotFromDiscord(interaction, deadlineKey, now = new Date()) {
  const deadline = deadlineForDateKey(deadlineKey);
  if (!deadline || now.getTime() < deadline.deadlineUnix * 1000 || isOldGraceDeadline(deadline, now)) {
    return { ok: false, error: "Diese Nachfrist ist noch nicht eröffnet oder bereits abgelaufen." };
  }
  const msg = interaction.message;
  const botId = interaction.guild?.client?.user?.id;
  if (!botId || msg?.author?.id !== botId
      || !msg.components?.some(row => row.components?.some(component => component.customId === PREFIX + deadlineKey))
      || !Number.isFinite(msg.createdTimestamp)
      || msg.createdTimestamp < deadline.deadlineUnix * 1000
      || msg.createdTimestamp > now.getTime()) {
    return { ok: false, error: "Der ursprüngliche Nachfrist-Button konnte nicht als aktuelle Bot-Meldung bestätigt werden." };
  }

  const managers = getManagers(interaction.guildId);
  if (managers.length !== ACTIVE_MANAGER_TARGET
      || new Set(managers.map(manager => String(manager.userId))).size !== ACTIVE_MANAGER_TARGET) {
    return { ok: false, error: "Managerliste nicht vollständig (" + managers.length + "/" + ACTIVE_MANAGER_TARGET + ")." };
  }
  const settings = getGuildSettings(interaction.guildId);
  const channelId = settings.top5ChannelId || DEFAULT_CHANNEL_ID;
  const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.messages?.fetch) {
    return { ok: false, error: "Der Top-5-Verlauf ist nicht erreichbar." };
  }
  const messages = await fetchMessageHistory(channel, {
    after: deadline.fridayUnix * 1000,
    maxPages: 12,
  });

  // Starting any newer round invalidates the old penalty button. The official
  // deadline notice can also prove this round existed if the start marker was
  // pruned; never infer a complete round from an arbitrary button alone.
  const relevant = messages.filter(message =>
    message.author?.id === botId
    && (message.createdTimestamp || 0) >= deadline.fridayUnix * 1000);
  const starts = relevant.filter(message => String(message.content || "").includes("Neue Top-5-Runde gestartet"));
  const newStart = starts.find(message => message.createdTimestamp > deadline.deadlineUnix * 1000);
  if (newStart) return { ok: false, error: "Inzwischen wurde bereits eine andere Top-5-Runde gestartet." };

  const matchingDeadlineNotice = relevant.some(message =>
    message.createdTimestamp >= deadline.deadlineUnix * 1000
    && message.createdTimestamp < deadline.deadlineUnix * 1000 + 24 * 3600_000
    && String(message.content || "").includes("Top-5-Abgabefrist beendet")
    && String(message.content || "").includes(deadline.label));
  const marker = starts.filter(message => message.createdTimestamp <= deadline.deadlineUnix * 1000)
    .sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0];
  if (!marker && !matchingDeadlineNotice) {
    return { ok: false, error: "Der Rundenbeginn und die ursprüngliche Fristmeldung konnten in Discord nicht bestätigt werden." };
  }

  const oldestAllowed = marker ? Math.max(deadline.fridayUnix * 1000, marker.createdTimestamp) : deadline.fridayUnix * 1000;
  const active = relevant.filter(message => message.createdTimestamp >= oldestAllowed
    && message.createdTimestamp <= now.getTime());
  const entries = new Map(), exemptions = new Map();
  for (const message of active.sort((a, b) => a.createdTimestamp - b.createdTimestamp)) {
    const submission = parseTop5SubmissionMessage(message);
    if (submission && Date.parse(submission.createdAt) >= deadline.fridayUnix * 1000
        && Date.parse(submission.createdAt) <= now.getTime()) {
      // The first recorded submission determines punctuality; a later
      // market-value correction cannot turn a timely submission into a fine.
      if (!entries.has(submission.userId)) entries.set(submission.userId, submission);
    }
    const exemption = parseTop5ExemptionMessage(message);
    if (exemption) exemptions.set(exemption.userId, exemption);
  }

  const missing = [], late = [], timely = [], exempted = [];
  for (const manager of managers) {
    const id = String(manager.userId);
    if (exemptions.has(id)) {
      exempted.push({ ...manager, exemption: exemptions.get(id) });
      continue;
    }
    const submission = entries.get(id);
    if (!submission) {
      missing.push(manager);
    } else if (Date.parse(submission.createdAt) > deadline.deadlineUnix * 1000) {
      late.push({ ...manager, submission });
    } else {
      timely.push({ ...manager, submission });
    }
  }
  return {
    ok: true,
    source: "discord-round-snapshot",
    state: {
      managers, deadline, deadlinePassed: true, rosterComplete: true,
      missing, late, timely, exempted, failed: [...missing, ...late],
    },
  };
}

export async function handleTop5GraceAnnouncementButton(interaction) {
  if (!interaction.isButton?.() || !String(interaction.customId || "").startsWith(PREFIX)) return false;
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({ content: "❌ Nur im Discord-Server nutzbar.", ephemeral: true });
    return true;
  }
  const admin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
  if (!admin) {
    await interaction.reply({ content: "❌ Nur die Ligaleitung kann diese Ankündigung veröffentlichen.", ephemeral: true });
    return true;
  }
  const settings = getGuildSettings(interaction.guildId);
  const top5ChannelId = settings.top5ChannelId || DEFAULT_CHANNEL_ID;
  if (String(interaction.channelId) !== String(top5ChannelId)) {
    await interaction.reply({ content: "❌ Dieser Button ist nur in #top5-abgabe nutzbar.", ephemeral: true });
    return true;
  }
  await interaction.deferReply({ ephemeral: true });
  const now = new Date();
  const clickedDeadline = interaction.customId.slice(PREFIX.length);
  if (isTop5WinterResetDeadline(clickedDeadline)) { await interaction.editReply(TOP5_WINTER_RESET_MESSAGE); return true; }
  let result = getMissingTop5Managers(interaction.guildId, ACTIVE_MANAGER_TARGET, now);
  const localIsValid = Boolean(getTop5Round(interaction.guildId)
    && result.deadlinePassed && result.rosterComplete
    && result.deadline?.dateKey === clickedDeadline
    && !isOldGraceDeadline(result.deadline, now));
  if (!localIsValid) {
    // The restart can rewrite local round.createdAt and make the Tuesday
    // computed from it disagree with this genuine Discord button.
    try {
      const recovered = await recoverTop5GraceSnapshotFromDiscord(interaction, clickedDeadline, now);
      if (!recovered.ok) {
        await interaction.editReply("❌ Nachfrist nicht freigegeben: " + recovered.error);
        return true;
      }
      result = recovered.state;
      console.log("♻️ KBB Top-5 grace state restored from Discord for " + clickedDeadline);
    } catch (error) {
      await interaction.editReply("❌ Nachfrist-Daten konnten nicht sicher wiederhergestellt werden: " + (error?.message || error));
      return true;
    }
  }
  if (!result.failed.length) {
    await interaction.editReply("✅ Keine fehlenden oder verspäteten Abgaben.");
    return true;
  }
  const lock = interaction.guildId + ":" + clickedDeadline;
  if (publishing.has(lock)) {
    await interaction.editReply("⏳ Eine Ankündigung wird gerade verarbeitet.");
    return true;
  }
  publishing.add(lock);
  try {
    const channelId = findAnnouncementChannelId(interaction.guild);
    if (!channelId) throw new Error("Ankündigungskanal nicht gefunden. Bitte /kbb settings announcement_channel einstellen.");
    const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased?.()) throw new Error("Ankündigungskanal nicht erreichbar.");
    // Read full, current season history to identify repeat offenders, including
    // old announcements written by humans. No guessing from current roster alone.
    const history = await fetchMessageHistory(channel, { after: Date.parse("2026-07-28T00:00:00Z"), maxPages: 12 });
    const existing = history.find(m => m.author?.id === interaction.guild.client.user?.id
      && String(m.content || "").includes(marker(interaction.guildId, clickedDeadline)));
    const offenders = [...result.missing, ...result.late];
    const previous = await resolvePriorPenaltyIds(
      interaction.guild, offenders, history, result.deadline.dateKey,
    );
    const announcement = buildTop5GraceAnnouncement(result, interaction.guildId, top5ChannelId, previous, now);
    if (existing) {
      if (existing.content !== announcement.content) {
        await existing.edit({ content: announcement.content, allowedMentions: { parse: [] } });
      }
      await interaction.editReply("✅ Bestehende Ankündigung geprüft und bei Bedarf aktualisiert. Keine erneute @everyone-Benachrichtigung.");
    } else {
      const sent = await channel.send({
        content: announcement.content,
        allowedMentions: { parse: ["everyone"], users: announcement.users },
      });
      await interaction.editReply("✅ Nachfrist-Ankündigung in <#" + channelId + "> veröffentlicht: "
        + (sent.url || "Nachricht gesendet") + ". "
        + result.failed.length + " betroffene Manager, davon " + previous.size + " Wiederholungsverstöße.");
    }
  } catch (error) {
    console.error("❌ KBB Nachfrist: " + (error?.message || error));
    await interaction.editReply("❌ Ankündigung nicht gesendet: " + (error?.message || error));
  } finally {
    publishing.delete(lock);
  }
  return true;
}



/**
 * Repair the bot's already-published Dec 8 notice after deployment, when the
 * documented Kas123 repeat was incorrectly labeled as a first offense.
 * This edits exactly one bot-owned message without sending a new @everyone,
 * posting new announcements, or touching Kickbase balances.
 */
export async function repairPublishedTop5GraceAnnouncement(guild, now = new Date()) {
  const dateKey = AUTO_REPAIR_DATE;
  if (isOldGraceDeadline({ dateKey }, now)) return { ok: true, skipped: true, reason: "outside-repair-window" };
  const existingKey = guild.id + ":" + dateKey;
  if (repairedAnnouncements.has(existingKey)) return { ok: true, skipped: true, reason: "already-checked" };
  const channelId = findAnnouncementChannelId(guild);
  if (!channelId) return { ok: false, error: "Ankündigungskanal nicht gefunden." };
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.messages?.fetch) {
    return { ok: false, error: "Ankündigungskanal kann nicht gelesen werden." };
  }
  try {
    const currentMessages = await fetchMessageHistory(channel, {
      after: Date.parse("2026-12-08T00:00:00Z"),
      maxPages: 8,
    });
    const targetMarker = marker(guild.id, dateKey);
    const matches = currentMessages.filter(message =>
      message.author?.id === guild.client.user?.id
      && String(message.content || "").includes(targetMarker));
    if (!matches.length) {
      // The league owner may intentionally delete an incorrect announcement.
      // Do not re-publish or ping anyone from a scheduled repair job: the
      // existing admin control can generate a fresh, corrected notification.
      repairedAnnouncements.add(existingKey);
      return { ok: true, skipped: true, reason: "notice-deleted-use-admin-button" };
    }
    if (matches.length !== 1) {
      return {
        ok: false,
        error: "Mehrere passende Ankündigungen: sicherheitshalber keine automatische Bearbeitung.",
      };
    }
    const message = matches[0];
    const originalContent = String(message.content || "");
    let content = originalContent;
    const fineLine = /^• <@!?(\d{16,22})> — \*\*2\.000\.000 €\*\* \(Erstverstoß\)$/gm;
    const candidates = [...originalContent.matchAll(fineLine)];
    let historical = null;
    let repaired = 0;
    for (const match of candidates) {
      const identified = await resolveManagerAliases(guild, { userId: match[1] });
      let confirmedRepeat = identified.aliases.some(alias =>
        DOCUMENTED_PREVIOUS_USERNAMES.has(alias));
      if (!confirmedRepeat) {
        // The historical moderator notice refers to the same stable Discord
        // user ID. This works even when the member has changed username or
        // the Discord member lookup is temporarily unavailable.
        if (!historical) {
          try {
            historical = await fetchMessageHistory(channel, {
              after: Date.parse("2026-07-28T00:00:00Z"), maxPages: 12,
            });
          } catch (error) {
            // Do not block a verified correction for Kas123 merely because
            // historic notices for some other manager are too old to scan.
            console.warn("⚠️ Top-5 historical penalty scan: " + (error?.message || error));
            historical = [];
          }
        }
        confirmedRepeat = top5HasPreviousPenalty(
          { userId: match[1] }, historical, dateKey,
        );
      }
      if (!confirmedRepeat) continue;
      content = content.replace(match[0],
        "• <@" + match[1] + "> — **3.000.000 €** (Wiederholungsverstoß)");
      repaired += 1;
    }
    if (repaired > 1) return { ok: false, error: "Mehrdeutige Wiederholungsverstöße: keine automatische Bearbeitung." };
    if (content !== originalContent) {
      await message.edit({
        content,
        allowedMentions: { parse: [] },
      });
    }
    // Keep retrying if a historical repeat may still need verification,
    // instead of permanently caching an unresolved username mismatch.
    const unresolved = candidates.length > 0 && repaired === 0
      && !originalContent.includes("3.000.000 €** (Wiederholungsverstoß)");
    if (unresolved) return { ok: false, error: "Vorheriger Strafverstoß nicht eindeutig nachweisbar; bitte Identität prüfen." };
    repairedAnnouncements.add(existingKey);
    return { ok: true, corrected: repaired, messageId: message.id };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

export function startTop5GraceAnnouncementScheduler(client) {
  const run = async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        const result = await ensureTop5GraceAnnouncementButton(guild);
        if (!result.ok) console.warn("⚠️ Top-5-Nachfrist-Button: " + result.error);
        const repaired = await repairPublishedTop5GraceAnnouncement(guild);
        if (!repaired.ok) console.warn("⚠️ Top-5-Korrektur: " + repaired.error);
        else if (repaired.corrected) console.log("✅ Top-5-Strafankündigung korrigiert: " + repaired.messageId);
      } catch (error) {
        console.warn("⚠️ Top-5-Nachfrist-Button für " + guild.id + ": " + (error?.message || error));
      }
    }
  };
  setTimeout(() => run().catch(() => null), 15_000);
  return setInterval(() => run().catch(() => null), 60_000);
}

