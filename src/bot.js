import "dotenv/config";
import { readFileSync } from "node:fs";
import {
  Client,
  Events,
  GatewayIntentBits,
} from "discord.js";

import { registerConfiguredCommands, registerCommandsForGuild } from "./registerCommands.js";
import pingCommand from "./commands/ping.js";
import kbbCommand from "./commands/kbb.js";
import { runKbbHelp, runKickbaseInfo } from "./commands/kbbDiagnostics.js";
import { runKickbaseFeedTest } from "./commands/kbbFeedTest.js";
import { runKickbaseOwnerTest } from "./commands/kbbOwnerTest.js";
import { runLivetickerStatus } from "./commands/kbbLivetickerStatus.js";
import { runTop5MarketValueRetry } from "./commands/kbbTop5MarketValueRetry.js";
import { runTop5Start } from "./commands/kbbTop5Start.js";
import { startTop5DeadlineScheduler } from "./utils/top5Deadline.js";
import { startTop5LateSubmissionScheduler } from "./utils/top5LateSubmissionScheduler.js";
import { handleTop5GraceAnnouncementButton, startTop5GraceAnnouncementScheduler } from "./utils/top5GraceAnnouncement.js";
import { startKickbaseTransferFeedScheduler } from "./utils/kickbaseTransferFeedScheduler.js";
import { handleTop5Button, handleTop5ButtonModal } from "./utils/top5ButtonHandler.js";
import { runTop5ResetWithUi } from "./utils/top5ResetHandler.js";
import {
  LIVETICKER_CHANNEL_ID,
  ensureLivetickerNotificationControl,
  handleLivetickerNotificationButton,
  installLivetickerNotificationSendGuard,
} from "./utils/liveTickerNotifications.js";
import { LEAGUE_2 } from "./utils/leagueContext.js";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
  ],
});

const commands = new Map([
  [pingCommand.data.name, pingCommand],
  [kbbCommand.data.name, kbbCommand],
]);

client.once(Events.ClientReady, async () => {
  console.log(`✅ KBB Bot logged in as ${client.user.tag}`);

  let startupHealthy = true;
  try {
    await registerConfiguredCommands(client);
  } catch (err) {
    startupHealthy = false;
    console.error("❌ Slash command registration failed:", err?.message || err);
  }

  startTop5DeadlineScheduler(client);
  startTop5LateSubmissionScheduler(client);
  startTop5GraceAnnouncementScheduler(client);
  console.log("⏰ Top-5 deadline scheduler active: Tuesday 22:00 Europe/Berlin");
  console.log("⚠️ Top-5 late-submission recovery active until the round is closed/new Friday round starts.");

  // One shared production channel for transfers + Bundesliga live events.
  // Set before dynamically importing the livefeed module because that module reads
  // KBB_GOAL_CHANNEL_ID during module initialization. This only feeds the
  // Liga-1 default channel; the Liga-2 instances below always use the fixed
  // channel from their league context and never read this variable.
  process.env.KBB_GOAL_CHANNEL_ID = LIVETICKER_CHANNEL_ID;

  // Give the existing Discord recovery a short head start. Discloud deployments can
  // start with an empty local manager JSON, while the durable manager snapshot is
  // restored from Discord immediately after login.
  await new Promise(resolve => setTimeout(resolve, 8_000));

  // Install opt-out guard BEFORE starting either feed. Refreshing old
  // control messages can require many Discord history requests and must
  // never delay or prevent the Bundesliga scheduler from starting.
  try {
    await installLivetickerNotificationSendGuard(client);
  } catch (error) {
    startupHealthy = false;
    console.error(`❌ Liveticker notification guard startup: ${error?.message || error}`);
  }

  try {
    startKickbaseTransferFeedScheduler(client);
    console.log(`💸 Automatic Kickbase transfer feed scheduler started in liveticker ${LIVETICKER_CHANNEL_ID}.`);
  } catch (error) {
    startupHealthy = false;
    console.error(`❌ Kickbase transfer feed startup: ${error?.message || error}`);
  }

  // Second league ("187 ZWEITELIGABANDE"): same feeds, separate league
  // context, own liveticker channel in the "Bundesliga 2" category and
  // owner data from Liga 2. A Liga-2 startup failure must not take the
  // running Liga-1 feeds down, so it only logs without touching
  // startupHealthy.
  try {
    startKickbaseTransferFeedScheduler(client, LEAGUE_2);
    console.log(`💸 Automatic Kickbase transfer feed scheduler started for ${LEAGUE_2.label} in liveticker ${LEAGUE_2.livetickerChannelId}.`);
  } catch (error) {
    console.error(`❌ Kickbase transfer feed startup (${LEAGUE_2.label}): ${error?.message || error}`);
  }

  try {
    const { startBundesligaLiveFeedSchedulerV5 } = await import("./utils/bundesligaLiveFeedSchedulerV5.js");
    startBundesligaLiveFeedSchedulerV5(client);
    console.log(`⚽ Bundesliga live feed V5 scheduler started in liveticker ${LIVETICKER_CHANNEL_ID}.`);
    try {
      startBundesligaLiveFeedSchedulerV5(client, LEAGUE_2);
      console.log(`⚽ Bundesliga live feed V5 scheduler started for ${LEAGUE_2.label} in liveticker ${LEAGUE_2.livetickerChannelId}.`);
    } catch (error) {
      console.error(`❌ Bundesliga live feed V5 startup (${LEAGUE_2.label}): ${error?.stack || error}`);
    }
  } catch (error) {
    startupHealthy = false;
    console.error(`❌ Bundesliga live feed V5 startup: ${error?.stack || error}`);
  }

  // This long-running control-message maintenance is independent from the
  // feeds. Any error is reported without stopping Bundesliga notifications.
  void ensureLivetickerNotificationControl(client).catch(error => {
    console.error(`❌ Liveticker notification control startup: ${error?.stack || error}`);
  });

  console.log("🧪 Kickbase diagnostics routes active.");
  // Generated only in the code-only release archive. A ready marker ties
  // runtime verification to this exact tested Git commit, not old logs.
  try {
    const release = JSON.parse(readFileSync(new URL("./release-info.json", import.meta.url), "utf8"));
    if (startupHealthy && /^\d+\.\d+\.\d+$/.test(release.version) && /^[0-9a-f]{40}$/.test(release.commit)) {
      process.env.KBB_RELEASE_COMMIT = release.commit;
      console.log(`KBB_DEPLOY_READY version=${release.version} commit=${release.commit}`);
    }
  } catch { /* manual deployments may not contain release-info.json */ }
});

client.on(Events.GuildCreate, async (guild) => {
  try {
    console.log(`➕ KBB Bot joined guild: ${guild.name} (${guild.id})`);
    await registerCommandsForGuild(guild.id);
  } catch (err) {
    console.error("❌ Failed to register commands after guild join:", err?.message || err);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isButton()) {
      if (await handleLivetickerNotificationButton(interaction)) return;
      if (await handleTop5GraceAnnouncementButton(interaction)) return;
      if (await handleTop5Button(interaction)) return;
    }

    if (interaction.isModalSubmit()) {
      if (await handleTop5ButtonModal(interaction)) return;
      if (await kbbCommand.handleModalSubmit?.(interaction)) return;
    }

    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === "kbb") {
      const subcommand = interaction.options.getSubcommand(false);
      if (subcommand === "kickbase-info") return runKickbaseInfo(interaction);
      if (subcommand === "top5-mw-retry") {
        console.log(`💰 /kbb top5-mw-retry requested by ${interaction.user.tag} (${interaction.user.id})`);
        if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ ephemeral: true });
        return runTop5MarketValueRetry(interaction);
      }
      if (subcommand === "liveticker-status") {
        if (!interaction.deferred && !interaction.replied) {
          await interaction.deferReply({ ephemeral: true });
        }
        return runLivetickerStatus(interaction);
      }
      if (subcommand === "owner-test") {
        console.log(`🔎 /kbb owner-test requested by ${interaction.user.tag} (${interaction.user.id})`);
        // Discord requires an initial ACK within three seconds. Defer in
        // the central handler BEFORE the potentially slow Kickbase scan.
        if (!interaction.deferred && !interaction.replied) {
          await interaction.deferReply({ ephemeral: true });
        }
        return runKickbaseOwnerTest(interaction);
      }
      if (subcommand === "feed-test") {
        console.log(`🧪 /kbb feed-test requested by ${interaction.user.tag} (${interaction.user.id})`);
        if (!interaction.deferred && !interaction.replied) {
          await interaction.deferReply({ ephemeral: true });
        }
        return runKickbaseFeedTest(interaction);
      }
      if (subcommand === "top5-start") return runTop5Start(interaction);
      if (subcommand === "top5-reset") return runTop5ResetWithUi(interaction);
      if (subcommand === "help") return runKbbHelp(interaction);
    }

    const command = commands.get(interaction.commandName);
    if (!command) {
      return interaction.reply({
        content: "❌ Unknown command.",
        ephemeral: true,
      });
    }

    return await command.execute(interaction);
  } catch (err) {
    console.error("❌ Interaction error:", err?.message || err);

    try {
      const payload = {
        content: "❌ Beim Ausführen des Commands ist ein Fehler passiert.",
        ephemeral: true,
      };

      if (interaction.deferred || interaction.replied) {
        return interaction.editReply(payload);
      }

      return interaction.reply(payload);
    } catch {}
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error("❌ DISCORD_TOKEN missing in environment.");
  process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);

