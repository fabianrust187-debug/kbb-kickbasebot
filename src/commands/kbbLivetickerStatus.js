import { PermissionFlagsBits } from "discord.js";
import { buildErrorEmbed, buildKbbEmbed } from "../utils/embeds.js";

function isAdmin(interaction) {
  return !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
    || !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
}

export async function runLivetickerStatus(interaction) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ ephemeral: true });
  }
  if (!interaction.guild || !isAdmin(interaction)) {
    return interaction.editReply({
      embeds: [buildErrorEmbed("Dieser Diagnosebefehl steht nur der Ligaleitung zur Verfügung.")],
    });
  }

  let timer;
  try {
    // Import lazily because the scheduler reads KBB_GOAL_CHANNEL_ID after
    // startup assigns the protected production channel.
    const { diagnoseBundesligaLiveFeed } = await import("../utils/bundesligaLiveFeedSchedulerV5.js");
    const report = await Promise.race([
      diagnoseBundesligaLiveFeed(interaction.guildId),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("ESPN_DIAG_TIMEOUT")), 70_000);
      }),
    ]);
    const failures = report.errors?.slice(0, 5) || [];
    const lines = [
      `**ESPN-Datum:** ${report.date}`,
      `**Liveticker-Kanal:** <#${report.channelId}>`,
      `**Spiele im ESPN-Scoreboard:** ${report.todayGames}`,
      `**Laufend / beendet / auswertbar:** ${report.liveGames} / ${report.completedGames} / ${report.eligibleGames}`,
      `**Erkannte Tore / Ereignisse:** ${report.parsedGoals} / ${report.parsedActions}`,
      `**OpenLigaDB-Ersatzquelle (letzter Poll):** ${report.openLigaDbFallbackGoals === null ? "noch nicht geprüft" : `${report.openLigaDbFallbackGoals} Tore erkannt`}`,
      report.openLigaDbFallbackError ? `**Ersatzquelle-Fehler:** ${report.openLigaDbFallbackError}` : "",
      `**Fehlerhafte Spiel-Details:** ${report.matchSummariesFailed}`,
      `**Bereits bekannte Ereignisse:** ${report.seenEvents}`,
      `**Wartende Tore / Verletzungen:** ${report.pendingGoals} / ${report.pendingInjuries}`,
      `**Ausstehende Besitzerkorrekturen:** ${report.pendingOwnerEdits}`,
      `**Letzter erfolgreicher Poll:** ${report.lastPollTime || "noch keiner in diesem Prozess"}`,
      report.lastPollError ? `**Letzter Poll-Fehler:** ${report.lastPollError}` : "",
      "",
      ...(report.matches.length ? [
        "**Spiele:**",
        ...report.matches.slice(0, 10).map(match =>
          `• ${match.teams} — ${match.state} — ${match.goalEvents} Tore/${match.totalEvents} Ereignisse${match.summaryOk === false ? " (Summary-Fehler)" : ""}`),
      ] : []),
      ...(failures.length ? ["", "**Fehlerdetails:**", ...failures.map(message => `• ${message}`)] : []),
      "",
      "ℹ️ Diese Diagnose veröffentlicht keine Tore und verändert keine Einstellungen.",
    ].filter(Boolean);
    let status = "🟢";
    if (failures.length || !report.todayGames || (report.eligibleGames && !report.parsedActions)) status = "🟠";
    if (report.lastPollError || !report.lastPollTime) status = "🔴";
    return interaction.editReply({
      embeds: [buildKbbEmbed({
        title: `${status} Bundesliga-Liveticker – Live-Diagnose`,
        description: lines.join("\n").slice(0, 3950),
        footer: "187 KICKBASEBANDE • Privater Admin-Check",
      })],
    });
  } catch (error) {
    console.error(`❌ /kbb liveticker-status: ${error?.message || error}`);
    return interaction.editReply({
      embeds: [buildErrorEmbed(error?.message === "ESPN_DIAG_TIMEOUT"
        ? "Die ESPN-Diagnose dauerte länger als 70 Sekunden. Bitte Discloud-Logs auf Bundesliga V5 poll/summary prüfen."
        : `ESPN-Diagnose fehlgeschlagen: ${error?.message || error}`)],
    });
  } finally {
    clearTimeout(timer);
  }
}
