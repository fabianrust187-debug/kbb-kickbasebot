import { isTop5WinterResetPaused, isTop5WinterResetRound, TOP5_WINTER_RESET_MESSAGE } from "./top5ScheduleGate.js";
import { ACTIVE_MANAGER_TARGET } from "./activeManagerRoster.js";
import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { buildKbbEmbed } from "./embeds.js";
import { getGuildSettings } from "./guildSettings.js";
import { formatMarketValue } from "./kickbaseApi.js";
import { addManager, getManagers } from "./managerStore.js";
import { finalizeTop5RoundIfComplete, isTop5DeadlinePassed } from "./top5Deadline.js";
import { TOP5_BUTTON_PREFIX } from "./top5Button.js";
import {
  formatTop5SubmissionLine,
  submitTop5WithMarketValue,
} from "./top5SubmissionService.js";
import {
  getTop5Round,
  getTop5SubmissionForUser,
  getTop5ExemptionForUser,
} from "./top5Store.js";

const DEFAULT_TOP5_CHANNEL_ID = process.env.TOP5_CHANNEL_ID || "1522249357179617331";
const TOP5_TARGET = ACTIVE_MANAGER_TARGET;
const TOP5_BUTTON_MODAL_PREFIX = "kbb_top5_button_submit:";

function getTop5ChannelId(guildId) {
  const settings = getGuildSettings(guildId);
  return settings.top5ChannelId || DEFAULT_TOP5_CHANNEL_ID;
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

function buildLookupError(result) {
  const suggestions = result.lookup?.suggestions?.length
    ? `\n\nMögliche Treffer:\n${result.lookup.suggestions.map(name => `• **${name}**`).join("\n")}`
    : "";

  return `❌ ${result.error || "Spieler konnte bei Kickbase nicht eindeutig gefunden werden."}${suggestions}\n\nBitte den Spielernamen genauer eingeben und erneut versuchen.`;
}

async function buttonBelongsToLatestVisibleRound(interaction) {
  const channel = interaction.channel;
  if (!channel?.messages?.fetch || !interaction.message?.createdTimestamp) return false;

  const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!recent) return false;

  const latestStart = [...recent.values()]
    .filter(message => (
      message.author?.id === interaction.guild?.client.user?.id
      && String(message.content || "").includes("Neue Top-5-Runde gestartet")
    ))
    .sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0];

  if (!latestStart) return false;
  return interaction.message.createdTimestamp >= latestStart.createdTimestamp;
}

export async function handleTop5Button(interaction) {
  if (!interaction.isButton?.() || !interaction.customId?.startsWith(TOP5_BUTTON_PREFIX)) return false;

  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({ content: "❌ Nur auf dem KBB-Server nutzbar.", ephemeral: true });
    return true;
  }

  const top5ChannelId = getTop5ChannelId(interaction.guildId);
  if (String(interaction.channelId) !== String(top5ChannelId)) {
    await interaction.reply({ content: `❌ Top-5-Abgaben sind nur in <#${top5ChannelId}> möglich.`, ephemeral: true });
    return true;
  }

  const clickedRoundId = interaction.customId.slice(TOP5_BUTTON_PREFIX.length);
  const activeRound = getTop5Round(interaction.guildId);
  if (isTop5WinterResetPaused() || isTop5WinterResetRound(activeRound)) {
    await interaction.reply({ content: TOP5_WINTER_RESET_MESSAGE, ephemeral: true });
    return true;
  }
  if (!activeRound?.id) {
    await interaction.reply({ content: "🔄 Aktuell ist keine Top-5-Runde geöffnet.", ephemeral: true });
    return true;
  }

  if (activeRound.closedAt) {
    await interaction.reply({ content: "🔒 Diese Top-5-Runde ist bereits endgültig abgeschlossen.", ephemeral: true });
    return true;
  }

  if (activeRound.id !== clickedRoundId) {
    const stillCurrent = await buttonBelongsToLatestVisibleRound(interaction);
    if (!stillCurrent) {
      await interaction.reply({ content: "🔄 Dieser Button gehört zu einer bereits beendeten Top-5-Runde. Bitte nutze den aktuellen Button im Channel.", ephemeral: true });
      return true;
    }
  }

  if (getTop5ExemptionForUser(interaction.guildId, interaction.user.id)) {
    await interaction.reply({ content: "🔓 Du bist für diese Top-5-Runde von der Abgabepflicht befreit.", ephemeral: true });
    return true;
  }

  const existing = getTop5SubmissionForUser(interaction.guildId, interaction.user.id);
  if (existing) {
    await interaction.reply({
      content: `✅ Du hast in dieser Runde bereits **${existing.playerName}** abgegeben. Marktwert bei Abgabe: **${formatMarketValue(existing.marketValue)}**`,
      ephemeral: true,
    });
    return true;
  }

  const managers = getManagers(interaction.guildId);
  const registered = managers.some(manager => manager.userId === interaction.user.id);
  if (!registered) {
    if (managers.length >= TOP5_TARGET) {
      await interaction.reply({ content: "❌ Die KBB-Managerliste ist bereits vollständig und du bist dort nicht eingetragen.", ephemeral: true });
      return true;
    }

    const added = addManager(interaction.guildId, interaction.user, interaction.user);
    if (!added.ok && !added.duplicate) {
      await interaction.reply({ content: "❌ Deine Top-5-Abgabe konnte nicht vorbereitet werden. Bitte kurz bei der Ligaleitung melden.", ephemeral: true });
      return true;
    }
  }

  const late = isTop5DeadlinePassed(interaction.guildId);
  const modal = new ModalBuilder()
    .setCustomId(`${TOP5_BUTTON_MODAL_PREFIX}${interaction.guildId}:${interaction.user.id}:${activeRound.id}`)
    .setTitle(late ? "Top-5 verspätet nachreichen" : "Top-5-Spieler abgeben");

  const input = new TextInputBuilder()
    .setCustomId("player_name")
    .setLabel("Welchen Spieler gibst du ab?")
    .setPlaceholder("z.B. Kane oder Harry Kane")
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(80)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  await interaction.showModal(modal);
  return true;
}

export async function handleTop5ButtonModal(interaction) {
  if (!interaction.isModalSubmit?.() || !interaction.customId?.startsWith(TOP5_BUTTON_MODAL_PREFIX)) return false;

  const payload = interaction.customId.slice(TOP5_BUTTON_MODAL_PREFIX.length);
  const [guildId, userId, roundId] = payload.split(":");

  if (guildId !== interaction.guildId || userId !== interaction.user.id) {
    await interaction.reply({ content: "❌ Dieses Top-5-Formular gehört nicht zu dir.", ephemeral: true });
    return true;
  }

  const activeRound = getTop5Round(interaction.guildId);
  if (isTop5WinterResetPaused() || isTop5WinterResetRound(activeRound)) {
    await interaction.reply({ content: TOP5_WINTER_RESET_MESSAGE, ephemeral: true });
    return true;
  }
  if (!activeRound?.id || activeRound.id !== roundId) {
    await interaction.reply({ content: "🔄 Diese Top-5-Runde wurde inzwischen beendet. Bitte nutze den aktuellen Button im Channel.", ephemeral: true });
    return true;
  }

  if (activeRound.closedAt) {
    await interaction.reply({ content: "🔒 Diese Top-5-Runde ist bereits endgültig abgeschlossen.", ephemeral: true });
    return true;
  }

  await interaction.deferReply({ ephemeral: true });
  const inputName = interaction.fields.getTextInputValue("player_name");
  const result = await submitTop5WithMarketValue(
    interaction.guildId,
    interaction.user,
    inputName,
    TOP5_TARGET,
  );

  if (!result.ok) {
    if (result.lookupError) {
      await interaction.editReply({ content: buildLookupError(result) });
      return true;
    }

    const message = result.duplicate
      ? `✅ Du hast in dieser Runde bereits **${result.submission.playerName}** abgegeben. Marktwert: **${formatMarketValue(result.submission.marketValue)}**`
      : `❌ ${result.error || "Speichern fehlgeschlagen."}`;
    await interaction.editReply({ content: message });
    return true;
  }

  await interaction.channel?.send({
    content: `${formatTop5SubmissionLine(interaction.user.id, result.submission)}${result.late ? " • ⚠️ **verspätet nachgereicht**" : ""}`,
    allowedMentions: { users: [interaction.user.id], parse: [] },
  }).catch(() => null);

  if (result.complete) {
    const finalized = await finalizeTop5RoundIfComplete(interaction.guild, {
      source: result.late ? "late-button-submission" : "button-submission",
    }).catch(() => null);

    if (!finalized?.closed) {
      await interaction.channel?.send({ embeds: [buildTop5SummaryEmbed(result.submissions)] }).catch(() => null);
    }
  }

  const apiWarning = result.submission.marketValue !== null
    ? ""
    : "\n⚠️ Kickbase konnte den Marktwert nicht liefern. Die Abgabe bleibt gespeichert. Mit `/kbb top5-mw-retry` kannst du ihn später nachladen.";

  const lateWarning = result.late
    ? "\n⚠️ **Die Abgabe ist verspätet. Eine bereits verhängte Strafe bleibt bestehen.**"
    : "";

  await interaction.editReply({
    content: `✅ Abgabe gespeichert: **${result.submission.playerName}** • MW: **${formatMarketValue(result.submission.marketValue)}** (${result.count}/${result.target})${lateWarning}${apiWarning}`,
  });
  return true;
}

