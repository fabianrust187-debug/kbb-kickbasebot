import { ACTIVE_MANAGER_TARGET, normalizedManagerName } from "../utils/activeManagerRoster.js";
import { ensureManagerRosterSnapshot } from "../utils/top5Recovery.js";
import {
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { buildErrorEmbed, buildKbbEmbed, buildSuccessEmbed } from "../utils/embeds.js";
import { getGuildSettings, setGuildSettings } from "../utils/guildSettings.js";
import { addManager, getManagers, removeManager } from "../utils/managerStore.js";
import { formatMarketValue } from "../utils/kickbaseApi.js";
import { finalizeTop5RoundIfComplete, getMissingTop5Managers, getRoundDeadline, publishMissingTop5 } from "../utils/top5Deadline.js";
import { getUpcomingVerifiedTop5Schedule, isTop5WinterResetPaused, isTop5WinterResetRound, TOP5_WINTER_RESET_MESSAGE } from "../utils/top5ScheduleGate.js";
import { getDurableTop5History } from "../utils/top5History.js";
import {
  correctTop5WithMarketValue,
  formatTop5SubmissionLine,
  submitTop5WithMarketValue,
} from "../utils/top5SubmissionService.js";
import { fetchTop5ChannelHistory, parseTop5SubmissionMessage } from "../utils/top5Recovery.js";
import {
  exemptTop5Manager,
  getTop5ExemptionForUser,
  getTop5Exemptions,
  getTop5Round,
  getTop5SubmissionForUser,
  getTop5Submissions,
  resetTop5Round,
  revokeTop5Exemption,
} from "../utils/top5Store.js";

const LEAGUE_INFO = {
  name: "187 KICKBASEBANDE",
  season: "26/27",
  startDate: "28.07.",
  managers: ACTIVE_MANAGER_TARGET,
  startCapital: "Team + 50 Mio",
  entryFee: "20 €",
  payment: "paypal.me/Vegetarox",
};

const TOP5_CHANNEL_ID = process.env.TOP5_CHANNEL_ID || "1522249357179617331";
const TOP5_TARGET = ACTIVE_MANAGER_TARGET;

function hasManageServerPermission(interaction) {
  return !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
    || !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
}

function getTop5ChannelId(guildId) {
  const settings = getGuildSettings(guildId);
  return settings.top5ChannelId || TOP5_CHANNEL_ID;
}

function isTop5Channel(interaction) {
  return String(interaction.channelId || "") === String(getTop5ChannelId(interaction.guildId));
}

function normalizeNickname(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function escapeDiscordText(value) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/([*_~`>|])/g, "\\$1");
}

function splitDescription(text, maxLength = 3900) {
  const chunks = [];
  let current = "";
  for (const line of text.split("\n")) {
    if ((current + "\n" + line).length > maxLength) {
      chunks.push(current.trim());
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function buildRulesDescription() {
  return [
    `# 🟢 ${LEAGUE_INFO.name} | Saison ${LEAGUE_INFO.season}`,
    "",
    "Willkommen in der **187 KICKBASEBANDE**.",
    `Wir spielen die Bundesliga-Saison 26/27 mit **${LEAGUE_INFO.managers} aktiven Managern**, klaren Regeln und diesem Discord-Server als **verbindlicher zentraler Anlaufstelle**.`,
    "",
    "## 📌 Liga-Infos",
    `**Ligastart:** ${LEAGUE_INFO.startDate}`,
    `**Manager:** ${LEAGUE_INFO.managers}`,
    `**Startkapital:** ${LEAGUE_INFO.startCapital}`,
    `**Einsatz:** ${LEAGUE_INFO.entryFee}`,
    `**Zahlung:** ${LEAGUE_INFO.payment}`,
    "",
    "## 👥 1. Kaderregeln",
    "• Maximal **16 Spieler** im Kader.",
    "• Maximal **3 Spieler pro Bundesliga-Verein**.",
    "• Bei Überschreitung muss der Kader schnellstmöglich regelkonform reduziert werden.",
    "",
    "## 💰 2. Transferregeln – Kein Underpay",
    "**Underpay ist verboten.**",
    "Kein Spieler darf unter seinem zum Zeitpunkt des Transfers gültigen **Marktwert** verkauft werden.",
    "",
    "## 🔄 3. Top-5-Abgabe pro Spieltag",
    "Jeder Manager muss nach jedem Spieltag **einen seiner persönlichen Top-5-Spieler abgeben**.",
    "",
    "**Was bedeutet Top 5?**",
    "Gemeint sind die **5 Spieler deiner für diesen Spieltag eingeloggten Startelf, die an diesem Spieltag die meisten KICKBASE-Punkte erzielt haben**.",
    "Aus diesen fünf Spielern wählst du **einen Spieler** aus, den du abgibst.",
    "",
    "**Bankspieler zählen nicht.**",
    "Spieler, die nicht in deiner eingeloggten Startelf standen, können nicht als Top-5-Abgabe verwendet werden.",
    "",
    "**Verkauf nach dem Lock:**",
    "Ein Spieler darf nach dem Spieltags-Lock bereits verkauft werden. War er beim Lock in deiner Startelf eingeloggt, zählt er weiterhin für diesen Spieltag und kann bei entsprechender Punktzahl als Top-5-Abgabe gelten.",
    "",
    "**Verkauf ausschließlich an den KICKBASE-Markt:**",
    "✅ Verkauf an den KICKBASE-Markt",
    "❌ Verkauf an einen anderen Manager",
    "",
    "## 🤖 4. Discord-Bot-Abgabe ist verpflichtend",
    "Der Verkauf des Spielers in KICKBASE **alleine reicht nicht aus**.",
    "Jede Top-5-Abgabe muss zusätzlich im vorgesehenen Discord-Channel über **`/kbb top5`** eingetragen werden.",
    "",
    "Eine Top-5-Abgabe ist nur vollständig, wenn:",
    "✅ der richtige Top-5-Spieler an den **KICKBASE-Markt** verkauft wurde",
    "**UND**",
    "✅ die Abgabe über den **Discord-Bot** eingetragen wurde.",
    "",
    "❌ Nur KICKBASE-Verkauf = keine vollständige Abgabe",
    "❌ Nur Bot-Eintragung = keine gültige Abgabe",
    "✅ KICKBASE-Markt + Bot-Eintragung = vollständige Top-5-Abgabe",
    "",
    "**Abgabefrist:** Dienstag um **22:00 Uhr**.",
    "Der Marktwert wird bei der Bot-Abgabe automatisch aus KICKBASE gelesen und zum Zeitpunkt der Abgabe gespeichert.",
    "",
    "## ⚖️ 5. Fairplay & Verhalten",
    "Alle Manager spielen fair, aktiv und respektvoll.",
    "Nicht erlaubt sind insbesondere:",
    "• Absprachen zum Vorteil einzelner Manager",
    "• absichtliches Pushen anderer Teams",
    "• Marktmanipulation",
    "• Verkäufe unter Marktwert",
    "• Umgehung der Top-5-Regel",
    "• falsche oder bewusst irreführende Bot-Abgaben",
    "• Beleidigungen oder respektloses Verhalten",
    "• bewusstes Ausnutzen von Schlupflöchern",
    "",
    "Sollte eine Situation nicht ausdrücklich beschrieben sein, entscheidet die Ligaleitung im Sinne eines fairen Wettbewerbs und des Zwecks der jeweiligen Regel.",
    "",
    "## 🟨 6. Strafen",
    "Ein genauer Strafenkatalog folgt bzw. wird separat geführt.",
    "Mögliche Strafen: Verwarnung, Geldstrafe, Pflichtverkauf, interne Sanktionen oder Ausschluss aus der Liga.",
    "",
    "## 🚫 7. Ausschluss",
    "Ein Ausschluss kann insbesondere erfolgen bei:",
    "• Inaktivität über **3 Spieltage**",
    "• wiederholten Regelverstößen",
    "• schweren Fairplay-Verstößen",
    "• bewusster Manipulation",
    "• wiederholter Nichtbeachtung der Top-5-Abgabe",
    "• verweigerter Kommunikation mit der Ligaleitung",
    "",
    "Wer länger nicht aktiv sein kann, muss sich rechtzeitig bei der Ligaleitung melden.",
    "",
    "## 💬 8. Discord ist verbindlicher Teil der Liga",
    "Die komplette Liga-Kommunikation und Organisation läuft über diesen Discord-Server.",
    "Hier werden unter anderem Ankündigungen, Regeländerungen, Top-5-Abgaben, Strafen, Erinnerungen und organisatorische Infos veröffentlicht.",
    "Jeder Manager ist selbst dafür verantwortlich, regelmäßig in den Discord zu schauen.",
    "",
    "## ✅ Top-5-Regel in Kurzform",
    "**1️⃣** Spieltag mit eingeloggter Startelf spielen",
    "**2️⃣** Die 5 punktbesten Spieler deiner Startelf bestimmen",
    "**3️⃣** Einen davon auswählen",
    "**4️⃣** An den **KICKBASE-Markt** verkaufen",
    "**5️⃣** Über **`/kbb top5`** im Discord eintragen",
    "**6️⃣** Erst dann ist die Abgabe vollständig ✅",
  ].join("\n");
}

function buildLeagueEmbed(interaction) {
  const settings = getGuildSettings(interaction.guildId);
  const managers = getManagers(interaction.guildId);
  const top5ChannelId = getTop5ChannelId(interaction.guildId);
  return buildKbbEmbed({
    title: `⚽ ${LEAGUE_INFO.name} | Saison ${LEAGUE_INFO.season}`,
    description: [
      `• **Start:** ${LEAGUE_INFO.startDate}`,
      `• **Manager:** ${LEAGUE_INFO.managers}`,
      `• **Startkapital:** ${LEAGUE_INFO.startCapital}`,
      `• **Einsatz:** ${LEAGUE_INFO.entryFee}`,
      `• **Zahlung:** ${LEAGUE_INFO.payment}`,
      `• **Top-5-Frist:** Dienstag, 22:00 Uhr`,
      `• **Top-5-Marktwerte:** automatisch gespeichert`,
      "",
      "**Discord Setup**",
      `• Managerliste: **${managers.length}/${TOP5_TARGET}**`,
      `• Rules Channel: ${settings.rulesChannelId ? `<#${settings.rulesChannelId}>` : "nicht gesetzt"}`,
      `• Announcement Channel: ${settings.announcementChannelId ? `<#${settings.announcementChannelId}>` : "nicht gesetzt"}`,
      `• Top-5-Abgabe Channel: <#${top5ChannelId}>`,
    ].join("\n"),
  });
}

function buildTop5SummaryEmbed(submissions) {
  const list = submissions.map((entry, index) => (
    `**${index + 1}.** <@${entry.userId}> — **${entry.playerName}** — MW: **${formatMarketValue(entry.marketValue)}**`
  ));
  return buildKbbEmbed({
    title: "✅ Top-5-Abgabe komplett",
    description: [
      `Alle **${TOP5_TARGET} Manager** haben ihre Top-5-Abgabe eingetragen.`,
      "",
      "## 📋 Zusammenfassung",
      ...list,
    ].join("\n"),
    footer: "187 KICKBASEBANDE • Top-5-Abgabe",
  });
}

function buildTop5StatusEmbed(interaction) {
  const submissions = getTop5Submissions(interaction.guildId);
  const exemptions = getTop5Exemptions(interaction.guildId);
  const managers = getManagers(interaction.guildId);
  const activeRound = getTop5Round(interaction.guildId);
  const upcoming = getUpcomingVerifiedTop5Schedule();
  if (upcoming?.reason === "winter-reset") return buildKbbEmbed({ title: "⏸️ Top-5-Abgabe pausiert", description: TOP5_WINTER_RESET_MESSAGE });
  const currentDeadline = getRoundDeadline(interaction.guildId);
  const deadlineLines = (activeRound?.closedAt && upcoming) || (!activeRound && upcoming)
    ? [
        "**Runde:** abgeschlossen – Länderspielpause",
        `**Nächster Start:** ${upcoming.nextRoundStart}`,
        `**Nächste Frist:** ${upcoming.nextSubmissionDeadline}`,
      ]
    : [
        `**Frist:** ${currentDeadline?.label || "Dienstag, 22:00 Uhr"}`,
        activeRound?.closedAt ? "**Runde:** abgeschlossen" : "",
      ];
  return buildKbbEmbed({
    title: "📊 Top-5-Abgabe Status",
    description: [
      `**Abgegeben:** ${submissions.length}/${TOP5_TARGET}`,
      `**Befreit:** ${exemptions.length}`,
      `**Erledigt:** ${submissions.length + exemptions.length}/${TOP5_TARGET}`,
      `**Managerliste:** ${managers.length}/${TOP5_TARGET}`,
      ...deadlineLines,
      "",
      submissions.length
        ? submissions.map((entry, index) => `**${index + 1}.** <@${entry.userId}> — **${entry.playerName}** — MW: **${formatMarketValue(entry.marketValue)}**`).join("\n")
        : "Noch keine Spielerabgaben gespeichert.",
      exemptions.length
        ? `\n🔓 **Freigestellt (nur diese Runde):**\n${exemptions.map(entry => `• <@${entry.userId}> — ${escapeDiscordText(entry.reason)}`).join("\n")}`
        : "",
      managers.length < TOP5_TARGET
        ? `\n⚠️ ${TOP5_TARGET - managers.length} Teilnehmer noch nicht in der Managerliste. Die Fristprüfung funktioniert trotzdem.`
        : "",
    ].filter(Boolean).join("\n"),
  });
}

async function runHelp(interaction) {
  const top5ChannelId = getTop5ChannelId(interaction.guildId);
  const embed = buildKbbEmbed({
    title: "📘 KBB Bot Help",
    description: [
      "**Commands**",
      "• `/ping` — Bot-Status prüfen",
      "• `/kbb help` — Übersicht anzeigen",
      "• `/kbb rules` — Regelwerk anzeigen",
      "• `/kbb league` — Liga-Infos anzeigen",
      "• `/kbb name` — Kickbase-Namen in einem privaten Fenster eintragen",
      "• `/kbb top5` — private Top-5-Abgabe starten",
      "• `/kbb top5-status` — Abgabestand inklusive Marktwert anzeigen",
      "• `/kbb top5-history` — gespeicherte Top-5-Abgaben und Marktwerte abrufen",
      "• `/kbb top5-missing` — Fristprüfung manuell posten *(Admin)*",
      "• `/kbb top5-befreien manager:@Nutzer` — Manager für die aktuelle Runde freistellen *(Admin)*",
      "• `/kbb top5-reset` — neue Top-5-Runde starten *(Admin)*",
      "• `/kbb manager-add` — Manager zur Teilnehmerliste hinzufügen *(Admin)*",
      "• `/kbb manager-remove name:Raps` — ausgetretenen Manager entfernen; alternativ per User oder ID *(Admin)*",
      "• `/kbb manager-list` — Teilnehmerliste anzeigen",
      "• `/kbb setup` — Channels setzen *(Admin)*",
      "",
      `**Top-5-Abgabe Channel:** <#${top5ChannelId}>`,
      "**Automatische Fristprüfung:** jeden Dienstag um **22:00 Uhr (Europe/Berlin)**.",
    ].join("\n"),
  });
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

async function runRules(interaction) {
  const embeds = splitDescription(buildRulesDescription()).map((description, index) => buildKbbEmbed({
    title: index === 0 ? "📜 KBB Regelwerk" : `📜 KBB Regelwerk — Teil ${index + 1}`,
    description,
  }));
  return interaction.reply({ embeds, ephemeral: false });
}

async function runLeague(interaction) {
  return interaction.reply({ embeds: [buildLeagueEmbed(interaction)], ephemeral: true });
}

async function runName(interaction) {
  if (!interaction.guildId || !interaction.guild) {
    return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  }
  const modal = new ModalBuilder()
    .setCustomId(`kbb_name_submit:${interaction.guildId}:${interaction.user.id}`)
    .setTitle("Kickbase-Namen eintragen");
  const input = new TextInputBuilder()
    .setCustomId("kickbase_name")
    .setLabel("Wie heißt du bei Kickbase?")
    .setPlaceholder("z. B. Vegetarox")
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(32)
    .setRequired(true);
  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return interaction.showModal(modal);
}

async function runTop5(interaction) {
  if (isTop5WinterResetPaused() || isTop5WinterResetRound(getTop5Round(interaction.guildId))) return interaction.reply({ content: TOP5_WINTER_RESET_MESSAGE, ephemeral: true });
  if (!interaction.guildId) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  const top5ChannelId = getTop5ChannelId(interaction.guildId);
  if (!isTop5Channel(interaction)) return interaction.reply({ content: `❌ Top-5-Abgaben sind nur in <#${top5ChannelId}> möglich.`, ephemeral: true });

  const managers = getManagers(interaction.guildId);
  const registered = managers.some(manager => manager.userId === interaction.user.id);
  if (!registered) {
    if (managers.length >= TOP5_TARGET) {
      return interaction.reply({ content: "❌ Die KBB-Managerliste ist bereits vollständig und du bist dort nicht eingetragen.", ephemeral: true });
    }

    const added = addManager(interaction.guildId, interaction.user, interaction.user);
    if (!added.ok && !added.duplicate) {
      return interaction.reply({ content: "❌ Deine Top-5-Abgabe konnte nicht vorbereitet werden. Bitte kurz bei der Ligaleitung melden.", ephemeral: true });
    }
  }

  const exemption = getTop5ExemptionForUser(interaction.guildId, interaction.user.id);
  if (exemption) {
    return interaction.reply({
      content: "🔓 Du bist für die aktuelle Top-5-Runde von der Abgabe befreit.",
      ephemeral: true,
    });
  }
  const existing = getTop5SubmissionForUser(interaction.guildId, interaction.user.id);
  if (existing) {
    return interaction.reply({
      content: `✅ Du hast bereits **${existing.playerName}** abgegeben. Marktwert bei Abgabe: **${formatMarketValue(existing.marketValue)}**`,
      ephemeral: true,
    });
  }

  const modal = new ModalBuilder()
    .setCustomId(`kbb_top5_submit:${interaction.guildId}:${interaction.user.id}`)
    .setTitle("Top-5-Spieler abgeben");
  const input = new TextInputBuilder()
    .setCustomId("player_name")
    .setLabel("Welchen Spieler gibst du ab?")
    .setPlaceholder("z.B. Manuel Neuer")
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(80)
    .setRequired(true);
  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return interaction.showModal(modal);
}

async function runTop5Status(interaction) {
  if (!interaction.guildId) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  return interaction.reply({ embeds: [buildTop5StatusEmbed(interaction)], ephemeral: true });
}

async function runTop5History(interaction) {
  if (!interaction.guildId || !interaction.guild) {
    return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  }

  await interaction.deferReply({ ephemeral: true });
  const manager = interaction.options.getUser("manager");
  const limit = interaction.options.getInteger("anzahl") || 20;
  const history = await getDurableTop5History(interaction.guild, {
    userId: manager?.id || null,
    limit,
  });

  if (!history.ok) {
    return interaction.editReply({ embeds: [buildErrorEmbed(history.error || "Top-5-Historie konnte nicht geladen werden.")] });
  }

  if (!history.entries.length) {
    return interaction.editReply({ embeds: [buildKbbEmbed({
      title: "📚 Top-5-Historie",
      description: manager
        ? `Für ${manager} wurden noch keine gespeicherten Top-5-Abgaben gefunden.`
        : "Noch keine gespeicherten Top-5-Abgaben gefunden.",
    })] });
  }

  const lines = history.entries.map((entry, index) => {
    const timestamp = Math.floor(new Date(entry.createdAt).getTime() / 1000);
    return `**${index + 1}.** <@${entry.userId}> — **${entry.playerName}** — MW: **${formatMarketValue(entry.marketValue)}** — <t:${timestamp}:d>`;
  });

  return interaction.editReply({ embeds: [buildKbbEmbed({
    title: "📚 Top-5-Historie",
    description: [
      manager ? `Gefiltert nach: ${manager}` : `Letzte **${history.entries.length}** gespeicherte Abgaben`,
      "",
      ...lines,
      "",
      "Die Marktwerte entsprechen dem Wert zum Zeitpunkt der jeweiligen Abgabe.",
    ].join("\n"),
    footer: "187 KICKBASEBANDE • gespeicherte Top-5-Daten",
  })] });
}

async function runTop5Missing(interaction) {
  if (!interaction.guildId || !interaction.guild) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  if (!hasManageServerPermission(interaction)) return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });

  await interaction.deferReply({ ephemeral: true });
  const closeRound = interaction.options.getBoolean("runde_abschliessen") || false;
  const result = await publishMissingTop5(interaction.guild, { automatic: false, resetAfter: closeRound });

  if (!result.ok) {
    return interaction.editReply({ embeds: [buildErrorEmbed(result.error || "Fristprüfung fehlgeschlagen.")] });
  }

  return interaction.editReply({
    embeds: [buildSuccessEmbed(
      "✅ Top-5-Fristprüfung gepostet",
      closeRound
        ? "Die Auswertung wurde im Top-5-Channel veröffentlicht und die nächste Runde wurde gestartet."
        : "Die Auswertung wurde im Top-5-Channel veröffentlicht. Die aktuelle Runde bleibt geöffnet.",
    )],
  });
}

async function runTop5Befreien(interaction) {
  if (isTop5WinterResetPaused() || isTop5WinterResetRound(getTop5Round(interaction.guildId))) return interaction.reply({ content: TOP5_WINTER_RESET_MESSAGE, ephemeral: true });
  if (!interaction.guildId || !interaction.guild) {
    return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  }
  if (!hasManageServerPermission(interaction)) {
    return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });
  }

  const manager = interaction.options.getUser("manager", true);
  const reason = String(interaction.options.getString("grund") || "Am Freitag im Minus – keine Wertung").trim();
  await interaction.deferReply({ ephemeral: true });

  const channelId = getTop5ChannelId(interaction.guildId);
  const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel?.send) {
    return interaction.editReply({ embeds: [buildErrorEmbed("Top-5-Kanal ist nicht beschreibbar. Es wurde nichts geändert.")] });
  }

  const updated = exemptTop5Manager(interaction.guildId, manager.id, interaction.user, reason);
  if (!updated.ok) {
    return interaction.editReply({ embeds: [buildErrorEmbed(updated.error || "Freistellung fehlgeschlagen.")] });
  }

  // A bot-authored Discord notice makes this exemption recoverable after deploys.
  const notice = await channel.send({
    content: [
      "🔓 **Top-5-Freistellung**",
      `Manager: <@${manager.id}>`,
      `Grund: ${escapeDiscordText(updated.exemption.reason)}`,
      `Freigestellt von: <@${interaction.user.id}>`,
      "**Für diese Runde ist keine Spielerabgabe erforderlich. Keine Strafe wegen fehlender Abgabe.**",
    ].join("\n"),
    allowedMentions: { parse: [] },
  }).catch(() => null);

  if (!notice) {
    const rollback = revokeTop5Exemption(interaction.guildId, manager.id);
    return interaction.editReply({ embeds: [buildErrorEmbed(rollback.ok
      ? "Freistellung wurde nicht veröffentlicht und deshalb rückgängig gemacht."
      : "Discord-Nachricht fehlgeschlagen. Auch das Zurücksetzen war nicht möglich – bitte den Bot-Status prüfen.")] });
  }

  const final = await finalizeTop5RoundIfComplete(interaction.guild, {
    source: "admin-exemption",
  }).catch(error => ({ ok: false, error: error?.message || String(error) }));
  const result = getMissingTop5Managers(interaction.guildId);
  const count = result.submissions.length + result.exempted.length;
  const closing = final?.closed
    ? "🔒 **Die Top-5-Runde wurde vollständig abgeschlossen.**"
    : final?.alreadyClosed
      ? "🔒 Die Runde war bereits abgeschlossen."
      : final?.ok
        ? `Es fehlen noch **${result.missing.length}** Abgaben; die Runde wird nach deren Eingang automatisch geschlossen.`
        : `⚠️ Freistellung gespeichert, aber Rundenschluss konnte nicht bestätigt werden: ${final?.error || "unbekannt"}`;

  return interaction.editReply({ embeds: [buildSuccessEmbed(
    "🔓 Top-5-Freistellung gespeichert",
    [
      `Manager: ${manager}`,
      `Grund: **${escapeDiscordText(updated.exemption.reason)}**`,
      `Erledigt: **${count}/${TOP5_TARGET}** (${result.submissions.length} Abgaben, ${result.exempted.length} Freistellungen)`,
      closing,
    ].join("\n"),
  )] });
}

async function runTop5Correct(interaction) {
  if (!interaction.guildId || !interaction.guild) {
    return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  }
  if (!hasManageServerPermission(interaction)) {
    return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });
  }

  const manager = interaction.options.getUser("manager", true);
  const inputName = interaction.options.getString("spieler", true);
  const previous = getTop5SubmissionForUser(interaction.guildId, manager.id);
  if (!previous) {
    return interaction.reply({
      embeds: [buildErrorEmbed("Für diesen Manager gibt es in der aktuellen Runde keine Abgabe.")],
      ephemeral: true,
    });
  }

  await interaction.deferReply({ ephemeral: true });
  const result = await correctTop5WithMarketValue(
    interaction.guildId,
    manager,
    inputName,
    interaction.user,
  );

  if (!result.ok) {
    if (result.lookupError) {
      const suggestions = result.lookup?.suggestions?.length
        ? `\n\nMögliche Treffer:\n${result.lookup.suggestions.map(name => `• **${name}**`).join("\n")}`
        : "";
      return interaction.editReply({
        embeds: [buildErrorEmbed(`${result.error || "Spieler konnte bei Kickbase nicht eindeutig gefunden werden."}${suggestions}`)],
      });
    }

    return interaction.editReply({
      embeds: [buildErrorEmbed(result.error || "Top-5-Abgabe konnte nicht korrigiert werden.")],
    });
  }

  const channelId = getTop5ChannelId(interaction.guildId);
  const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
  let durable = false;
  let persistenceMode = "keine Discord-Sicherung";

  if (channel?.isTextBased?.() && channel.messages?.fetch) {
    const history = await fetchTop5ChannelHistory(channel).catch(() => []);
    const botId = interaction.guild.client.user?.id;
    const botMessages = history.filter(message => message.author?.id === botId);
    const lastBoundaryIndex = botMessages.reduce(
      (last, message, index) => String(message.content || "").includes("Neue Top-5-Runde gestartet") ? index : last,
      -1,
    );
    const currentRoundMessages = lastBoundaryIndex >= 0
      ? botMessages.slice(lastBoundaryIndex + 1)
      : botMessages;
    const originalMessage = [...currentRoundMessages]
      .reverse()
      .find(message => parseTop5SubmissionMessage(message)?.userId === manager.id);

    if (originalMessage?.edit) {
      durable = await originalMessage.edit({
        content: formatTop5SubmissionLine(manager.id, result.submission),
        allowedMentions: { users: [manager.id], parse: [] },
      }).then(() => true).catch(() => false);

      if (durable) persistenceMode = "ursprüngliche Abgabe-Nachricht aktualisiert";
    }

    if (!durable) {
      const fallbackMessage = await channel.send({
        content: formatTop5SubmissionLine(manager.id, result.submission),
        allowedMentions: { users: [manager.id], parse: [] },
      }).catch(() => null);

      durable = !!fallbackMessage;
      if (durable) persistenceMode = "korrigierte Recovery-Nachricht ergänzt";
    }

    if (durable) {
      await channel.send({
        content: [
          "🛠️ **Top-5-Korrektur durch Admin**",
          `<@${manager.id}>: **${escapeDiscordText(previous.playerName)}** → **${escapeDiscordText(result.submission.playerName)}**`,
          `Korrigiert von <@${interaction.user.id}>.`,
        ].join("\n"),
        allowedMentions: { users: [manager.id, interaction.user.id], parse: [] },
      }).catch(() => null);
    }
  }

  const apiWarning = result.lookup?.ok
    ? ""
    : "\n⚠️ Kickbase war beim Korrigieren nicht erreichbar; der neue Spieler wurde gespeichert, der Marktwert ist deshalb **nicht verfügbar**.";
  const durabilityWarning = durable
    ? ""
    : "\n⚠️ Die laufenden Bot-Daten wurden korrigiert, aber die Discord-Recovery konnte nicht aktualisiert werden. Vor einem Neustart bitte den Top-5-Channel prüfen.";

  return interaction.editReply({
    embeds: [buildSuccessEmbed(
      "✅ Top-5-Abgabe korrigiert",
      [
        `Manager: ${manager}`,
        `Vorher: **${escapeDiscordText(previous.playerName)}**`,
        `Jetzt: **${escapeDiscordText(result.submission.playerName)}**`,
        `Marktwert: **${formatMarketValue(result.submission.marketValue)}**`,
        `Sicherung: **${persistenceMode}**`,
        apiWarning,
        durabilityWarning,
      ].filter(Boolean).join("\n"),
    )],
  });
}

async function runTop5Reset(interaction) {
  if (isTop5WinterResetPaused()) return interaction.reply({ content: TOP5_WINTER_RESET_MESSAGE, ephemeral: true });
  if (!interaction.guildId) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  if (!hasManageServerPermission(interaction)) return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });
  const result = resetTop5Round(interaction.guildId, interaction.user);
  if (!result.ok) return interaction.reply({ embeds: [buildErrorEmbed(result.error || "Reset fehlgeschlagen.")], ephemeral: true });
  return interaction.reply({ embeds: [buildSuccessEmbed("🔄 Top-5-Runde zurückgesetzt", `Neue Runde gestartet. Channel: <#${getTop5ChannelId(interaction.guildId)}>`)], ephemeral: true });
}

async function runManagerAdd(interaction) {
  if (!interaction.guildId) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  if (!hasManageServerPermission(interaction)) return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });

  const user = interaction.options.getUser("user", true);
  if (user.bot) return interaction.reply({ embeds: [buildErrorEmbed("Bots können nicht als Manager eingetragen werden.")], ephemeral: true });

  const current = getManagers(interaction.guildId);
  if (current.some(manager => manager.userId === user.id)) {
    return interaction.reply({ embeds: [buildErrorEmbed(`${user} ist bereits in der Managerliste.`)], ephemeral: true });
  }
  if (current.length >= TOP5_TARGET) {
    return interaction.reply({ embeds: [buildErrorEmbed(`Die Managerliste ist bereits voll (${TOP5_TARGET}/${TOP5_TARGET}).`)], ephemeral: true });
  }

  const result = addManager(interaction.guildId, user, interaction.user);
  if (!result.ok) return interaction.reply({ embeds: [buildErrorEmbed(result.error || "Manager konnte nicht gespeichert werden.")], ephemeral: true });

  const count = getManagers(interaction.guildId).length;
  return interaction.reply({ embeds: [buildSuccessEmbed("✅ Manager eingetragen", `${user} wurde zur KBB-Managerliste hinzugefügt. **${count}/${TOP5_TARGET}**`)], ephemeral: true });
}

async function runManagerRemove(interaction) {
  if (!interaction.guildId || !interaction.guild) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  if (!hasManageServerPermission(interaction)) return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });

  const user = interaction.options.getUser("user");
  const explicitId = String(interaction.options.getString("id") || "").trim();
  const name = String(interaction.options.getString("name") || "").trim();
  const supplied = [Boolean(user), Boolean(explicitId), Boolean(name)].filter(Boolean).length;
  if (supplied !== 1) return interaction.reply({
    embeds: [buildErrorEmbed("Bitte genau ein Feld angeben: user, id oder name.")], ephemeral: true,
  });

  await interaction.deferReply({ ephemeral: true });
  const managers = getManagers(interaction.guildId);
  let managerId = user?.id || explicitId || null;

  if (name) {
    const target = normalizedManagerName(name);
    const matches = [];
    for (const manager of managers) {
      const member = interaction.guild.members.cache.get(manager.userId)
        || await interaction.guild.members.fetch(manager.userId).catch(() => null);
      const globalUser = member?.user
        || await interaction.client.users.fetch(manager.userId).catch(() => null);
      const knownNames = [
        manager.username, member?.displayName, member?.nickname,
        globalUser?.username, globalUser?.globalName,
      ];
      if (knownNames.some(value => normalizedManagerName(value) === target)) matches.push(manager.userId);
    }
    if (matches.length !== 1) return interaction.editReply({
      embeds: [buildErrorEmbed(matches.length
        ? "Der Name ist nicht eindeutig. Nutze stattdessen die Discord-ID."
        : "Manager nicht eindeutig gefunden. Verwende die Discord-ID (Feld id).")],
    });
    managerId = matches[0];
  }

  if (!/^\\d{16,22}$/.test(managerId || "")) return interaction.editReply({
    embeds: [buildErrorEmbed("Bitte eine gültige Discord-ID oder einen registrierten Manager auswählen.")],
  });

  const result = removeManager(interaction.guildId, managerId);
  if (!result.ok) return interaction.editReply({ embeds: [buildErrorEmbed(result.error || "Manager konnte nicht entfernt werden.")] });

  const count = getManagers(interaction.guildId).length;
  const snapshot = count === TOP5_TARGET
    ? await ensureManagerRosterSnapshot(interaction.guild, {
        channelId: getTop5ChannelId(interaction.guildId),
        target: TOP5_TARGET,
      }).catch(() => null)
    : null;
  return interaction.editReply({
    embeds: [buildSuccessEmbed("✅ Manager entfernt", [
      `<@${managerId}> wurde aus der aktiven KBB-Managerliste entfernt. **${count}/${TOP5_TARGET}**`,
      snapshot?.ok ? "✅ Der neue Manager-Systemstand wurde im Top-5-Kanal gesichert." : "⚠️ Der Systemstand wird beim nächsten Bot-Prüflauf erneut gesichert.",
      "Bisherige Top-5-Abgaben bleiben in der Historie erhalten.",
    ].join("\n"))],
  });
}

async function runManagerList(interaction) {
  if (!interaction.guildId) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  const managers = getManagers(interaction.guildId);
  const embed = buildKbbEmbed({
    title: "👥 KBB Managerliste",
    description: [
      `**Stand:** ${managers.length}/${TOP5_TARGET}`,
      "",
      managers.length
        ? managers.map((manager, index) => `**${index + 1}.** <@${manager.userId}>`).join("\n")
        : "Noch keine Manager hinterlegt.",
      "",
      managers.length === TOP5_TARGET
        ? "✅ Managerliste vollständig."
        : managers.length > TOP5_TARGET
          ? `⚠️ **${managers.length}/${TOP5_TARGET} Manager:** Bitte ausgetretene Mitglieder über \`/kbb manager-remove name:Raps\` entfernen.`
          : `⚠️ Es fehlen noch **${TOP5_TARGET - managers.length}** Einträge. Die Fristprüfung läuft trotzdem; nicht hinterlegte Teilnehmer können nur nicht namentlich ausgewertet werden.`,
    ].join("\n"),
  });
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

async function runSetup(interaction) {
  if (!interaction.guildId) return interaction.reply({ embeds: [buildErrorEmbed("Nur auf einem Server nutzbar.")], ephemeral: true });
  if (!hasManageServerPermission(interaction)) return interaction.reply({ embeds: [buildErrorEmbed("Du brauchst Manage Server oder Administrator.")], ephemeral: true });

  const rulesChannel = interaction.options.getChannel("rules_channel");
  const announcementChannel = interaction.options.getChannel("announcement_channel");
  const top5Channel = interaction.options.getChannel("top5_channel");
  const payload = {};

  if (rulesChannel) payload.rulesChannelId = rulesChannel.id;
  if (announcementChannel) payload.announcementChannelId = announcementChannel.id;
  if (top5Channel) payload.top5ChannelId = top5Channel.id;
  if (!Object.keys(payload).length) return interaction.reply({ embeds: [buildErrorEmbed("Bitte mindestens einen Channel auswählen.")], ephemeral: true });

  const ok = setGuildSettings(interaction.guildId, payload);
  if (!ok) return interaction.reply({ embeds: [buildErrorEmbed("Setup konnte nicht gespeichert werden.")], ephemeral: true });

  const settings = getGuildSettings(interaction.guildId);
  return interaction.reply({
    embeds: [buildSuccessEmbed("✅ KBB Setup gespeichert", [
      `**Rules Channel:** ${settings.rulesChannelId ? `<#${settings.rulesChannelId}>` : "nicht gesetzt"}`,
      `**Announcement Channel:** ${settings.announcementChannelId ? `<#${settings.announcementChannelId}>` : "nicht gesetzt"}`,
      `**Top-5-Abgabe Channel:** <#${settings.top5ChannelId || TOP5_CHANNEL_ID}>`,
    ].join("\n"))],
    ephemeral: true,
  });
}

async function handleNameModalSubmit(interaction) {
  const [, guildId, userId] = String(interaction.customId || "").split(":");
  if (guildId !== interaction.guildId || userId !== interaction.user.id) {
    await interaction.reply({ content: "❌ Dieses Namensformular gehört nicht zu dir.", ephemeral: true });
    return true;
  }

  await interaction.deferReply({ ephemeral: true });
  const nickname = normalizeNickname(interaction.fields.getTextInputValue("kickbase_name"));
  if (nickname.length < 2 || nickname.length > 32) {
    await interaction.editReply({ embeds: [buildErrorEmbed("Der Kickbase-Name muss zwischen 2 und 32 Zeichen lang sein.")] });
    return true;
  }

  const botMember = interaction.guild?.members.me || await interaction.guild?.members.fetchMe().catch(() => null);
  if (!botMember?.permissions?.has(PermissionFlagsBits.ManageNicknames)) {
    await interaction.editReply({ embeds: [buildErrorEmbed("Mir fehlt die Discord-Berechtigung **Nicknames verwalten**.")] });
    return true;
  }

  const member = await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
  if (!member) {
    await interaction.editReply({ embeds: [buildErrorEmbed("Dein Server-Profil konnte nicht geladen werden.")] });
    return true;
  }
  if (!member.manageable) {
    await interaction.editReply({ embeds: [buildErrorEmbed("Ich kann deinen Server-Nickname nicht ändern. Vermutlich steht deine Rolle über meiner Bot-Rolle oder du bist Server-Owner.")] });
    return true;
  }

  const previousName = member.displayName;
  const changed = await member.setNickname(nickname, "KBB Kickbase nickname sync").then(() => true).catch(() => false);
  if (!changed) {
    await interaction.editReply({ embeds: [buildErrorEmbed("Nickname konnte nicht geändert werden. Bitte Bot-Rolle und Berechtigungen prüfen.")] });
    return true;
  }

  await interaction.channel?.send({
    content: `🔄 <@${interaction.user.id}> hieß vorher **${escapeDiscordText(previousName)}** und heißt jetzt **${escapeDiscordText(nickname)}**.`,
    allowedMentions: { users: [interaction.user.id], parse: [] },
  }).catch(() => null);

  await interaction.editReply({ embeds: [buildSuccessEmbed("✅ Server-Nickname gesetzt", `Dein Name auf diesem Discord-Server wurde auf **${nickname}** gesetzt.`)] });
  return true;
}

async function handleTop5ModalSubmit(interaction) {
  const [, guildId, userId] = String(interaction.customId || "").split(":");
  if (guildId !== interaction.guildId || userId !== interaction.user.id) {
    await interaction.reply({ content: "❌ Diese Top-5-Abgabe gehört nicht zu dir.", ephemeral: true });
    return true;
  }
  const top5ChannelId = getTop5ChannelId(interaction.guildId);
  if (!isTop5Channel(interaction)) {
    await interaction.reply({ content: `❌ Top-5-Abgaben sind nur in <#${top5ChannelId}> möglich.`, ephemeral: true });
    return true;
  }

  await interaction.deferReply({ ephemeral: true });
  const inputName = interaction.fields.getTextInputValue("player_name");
  const result = await submitTop5WithMarketValue(interaction.guildId, interaction.user, inputName, TOP5_TARGET);

  if (!result.ok) {
    if (result.lookupError) {
      const suggestions = result.lookup?.suggestions?.length
        ? `\n\nMögliche Treffer:\n${result.lookup.suggestions.map(name => `• **${name}**`).join("\n")}`
        : "";
      await interaction.editReply({
        content: `❌ ${result.error || "Spieler konnte bei Kickbase nicht eindeutig gefunden werden."}${suggestions}\n\nBitte den Spielernamen möglichst vollständig eingeben und erneut versuchen.`,
      });
      return true;
    }

    const message = result.duplicate
      ? `✅ Du hast bereits **${result.submission.playerName}** abgegeben. Marktwert: **${formatMarketValue(result.submission.marketValue)}**`
      : `❌ ${result.error || "Speichern fehlgeschlagen."}`;
    await interaction.editReply({ content: message });
    return true;
  }

  await interaction.channel?.send({
    content: formatTop5SubmissionLine(interaction.user.id, result.submission),
    allowedMentions: { users: [interaction.user.id], parse: [] },
  }).catch(() => null);

  if (result.complete) {
    await interaction.channel?.send({ embeds: [buildTop5SummaryEmbed(result.submissions)] }).catch(() => null);
  }

  const apiWarning = result.submission.marketValue !== null
    ? ""
    : "\n⚠️ Kickbase konnte den Marktwert nicht liefern. Die Abgabe bleibt gespeichert. Mit `/kbb top5-mw-retry` kannst du ihn später nachladen.";

  await interaction.editReply({
    content: `✅ Abgabe gespeichert: **${result.submission.playerName}** • MW: **${formatMarketValue(result.submission.marketValue)}** (${result.count}/${result.target})${apiWarning}`,
  });
  return true;
}

export default {
  data: new SlashCommandBuilder()
    .setName("kbb")
    .setDescription("187 KICKBASEBANDE league commands")
    .addSubcommand(sub => sub.setName("help").setDescription("KBB Bot Hilfe anzeigen"))
    .addSubcommand(sub => sub.setName("rules").setDescription("Regelwerk anzeigen"))
    .addSubcommand(sub => sub.setName("league").setDescription("Liga-Informationen anzeigen"))
    .addSubcommand(sub => sub.setName("name").setDescription("Kickbase-Namen über privates Fenster eintragen"))
    .addSubcommand(sub => sub.setName("top5").setDescription("Private Top-5-Abgabe starten"))
    .addSubcommand(sub => sub.setName("top5-status").setDescription("Top-5-Abgabestand inklusive Marktwert anzeigen"))
    .addSubcommand(sub => sub
      .setName("top5-history")
      .setDescription("Gespeicherte Top-5-Abgaben und Marktwerte anzeigen")
      .addUserOption(option => option
        .setName("manager")
        .setDescription("Optional nur Abgaben eines Managers anzeigen")
        .setRequired(false))
      .addIntegerOption(option => option
        .setName("anzahl")
        .setDescription("Anzahl der Einträge (1-50, Standard 20)")
        .setMinValue(1)
        .setMaxValue(50)
        .setRequired(false)))
    .addSubcommand(sub => sub
      .setName("top5-missing")
      .setDescription("Fehlende oder verspätete Top-5-Abgaben öffentlich ausgeben")
      .addBooleanOption(option => option
        .setName("runde_abschliessen")
        .setDescription("Nach der Ausgabe direkt eine neue Top-5-Runde starten")
        .setRequired(false)))
    .addSubcommand(sub => sub
      .setName("top5-befreien")
      .setDescription("Manager für die aktuelle Top-5-Runde von der Abgabepflicht befreien (Admin)")
      .addUserOption(option => option
        .setName("manager")
        .setDescription("Welcher Manager muss diese Runde keinen Spieler abgeben?")
        .setRequired(true))
      .addStringOption(option => option
        .setName("grund")
        .setDescription("Grund, z. B. Freitag im Minus")
        .setMaxLength(120)
        .setRequired(false)))
    .addSubcommand(sub => sub
      .setName("top5-correct")
      .setDescription("Top-5-Abgabe eines Managers korrigieren (Admin)")
      .addUserOption(option => option
        .setName("manager")
        .setDescription("Manager mit der zu korrigierenden Abgabe")
        .setRequired(true))
      .addStringOption(option => option
        .setName("spieler")
        .setDescription("Richtiger Spielername")
        .setMinLength(2)
        .setMaxLength(80)
        .setRequired(true)))
    .addSubcommand(sub => sub.setName("top5-reset").setDescription("Top-5-Runde zurücksetzen"))
    .addSubcommand(sub => sub
      .setName("manager-add")
      .setDescription("Manager zur Teilnehmerliste hinzufügen")
      .addUserOption(option => option.setName("user").setDescription("Discord-Mitglied").setRequired(true)))
    .addSubcommand(sub => sub
      .setName("manager-remove")
      .setDescription("Manager entfernen, auch wenn er Discord bereits verlassen hat")
      .addUserOption(option => option.setName("user").setDescription("Discord-Mitglied").setRequired(false))
      .addStringOption(option => option.setName("name").setDescription("Managername, z.B. Raps").setRequired(false))
      .addStringOption(option => option.setName("id").setDescription("Discord-ID eines ausgetretenen Managers").setRequired(false)))
    .addSubcommand(sub => sub.setName("manager-list").setDescription("KBB-Managerliste anzeigen"))
    .addSubcommand(sub => sub
      .setName("setup")
      .setDescription("KBB Server-Channels konfigurieren")
      .addChannelOption(option => option.setName("rules_channel").setDescription("Channel für Regeln").addChannelTypes(ChannelType.GuildText).setRequired(false))
      .addChannelOption(option => option.setName("announcement_channel").setDescription("Channel für Ankündigungen").addChannelTypes(ChannelType.GuildText).setRequired(false))
      .addChannelOption(option => option.setName("top5_channel").setDescription("Channel für Top-5-Abgaben und Fristmeldungen").addChannelTypes(ChannelType.GuildText).setRequired(false))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand(false) || "help";
    if (sub === "help") return runHelp(interaction);
    if (sub === "rules") return runRules(interaction);
    if (sub === "league") return runLeague(interaction);
    if (sub === "name") return runName(interaction);
    if (sub === "top5") return runTop5(interaction);
    if (sub === "top5-status") return runTop5Status(interaction);
    if (sub === "top5-history") return runTop5History(interaction);
    if (sub === "top5-missing") return runTop5Missing(interaction);
    if (sub === "top5-befreien") return runTop5Befreien(interaction);
    if (sub === "top5-correct") return runTop5Correct(interaction);
    if (sub === "top5-reset") return runTop5Reset(interaction);
    if (sub === "manager-add") return runManagerAdd(interaction);
    if (sub === "manager-remove") return runManagerRemove(interaction);
    if (sub === "manager-list") return runManagerList(interaction);
    if (sub === "setup") return runSetup(interaction);
    return runHelp(interaction);
  },

  async handleModalSubmit(interaction) {
    if (interaction.customId?.startsWith("kbb_name_submit:")) return handleNameModalSubmit(interaction);
    if (interaction.customId?.startsWith("kbb_top5_submit:")) return handleTop5ModalSubmit(interaction);
    return false;
  },
};

