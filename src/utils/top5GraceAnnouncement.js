import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } from "discord.js";
import { getGuildSettings } from "./guildSettings.js";
import { getMissingTop5Managers } from "./top5Deadline.js";
import { getTop5Round } from "./top5Store.js";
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
  const earlierThan = new Date(deadlineDateKey + "T22:00:00+01:00").getTime();
  const username = String(manager.username || "").toLowerCase().trim();
  if (DOCUMENTED_PREVIOUS_USERNAMES.has(username) && deadlineDateKey > "2026-11-03") return true;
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
  const result = getMissingTop5Managers(interaction.guildId, ACTIVE_MANAGER_TARGET);
  const clickedDeadline = interaction.customId.slice(PREFIX.length);
  if (!getTop5Round(interaction.guildId) || !result.deadlinePassed || !result.rosterComplete
    || result.deadline?.dateKey !== clickedDeadline || isOldGraceDeadline(result.deadline, new Date())) {
    await interaction.editReply("❌ Diese Nachfrist-Aktion gehört nicht zur aktuellen gültigen Runde.");
    return true;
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
    const previous = new Set(offenders
      .filter(m => top5HasPreviousPenalty(m, history, result.deadline.dateKey))
      .map(m => String(m.userId)));
    const announcement = buildTop5GraceAnnouncement(result, interaction.guildId, top5ChannelId, previous);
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


export function startTop5GraceAnnouncementScheduler(client) {
  const run = async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        const result = await ensureTop5GraceAnnouncementButton(guild);
        if (!result.ok) console.warn("⚠️ Top-5-Nachfrist-Button: " + result.error);
      } catch (error) {
        console.warn("⚠️ Top-5-Nachfrist-Button für " + guild.id + ": " + (error?.message || error));
      }
    }
  };
  setTimeout(() => run().catch(() => null), 15_000);
  return setInterval(() => run().catch(() => null), 60_000);
}
