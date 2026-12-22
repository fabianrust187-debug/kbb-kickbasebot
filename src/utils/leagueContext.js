// League contexts for the Kickbase leagues served by this bot.
//
// Liga 1 is the historical default. Every module that accepts a league
// context must behave exactly as before when no context (or LEAGUE_1) is
// passed, so existing commands and the Liga-1 feeds stay untouched.
//
// The Liga-1 channel/role literals mirror the production constants in
// liveTickerNotifications.js (the single source of truth for Liga 1). They
// are repeated here so this module stays import-free and can be used by the
// low-level Kickbase modules without import cycles.

export const LEAGUE_1 = Object.freeze({
  key: "liga1",
  label: "Liga 1",
  leagueName: String(process.env.KICKBASE_LEAGUE_NAME || "187 KICKBASEBANDE").trim(),
  leagueId: String(process.env.KICKBASE_LEAGUE_ID || "").trim() || null,
  livetickerChannelId: "1549519679968510022",
  notificationRoleId: "1549523629811826708",
  // null = the ownership module applies its historical Liga-1 completeness
  // check (ACTIVE_MANAGER_TARGET). See kickbaseOwnershipReliable.js.
  expectedManagers: null,
});

export const LEAGUE_2 = Object.freeze({
  key: "liga2",
  label: "Liga 2",
  leagueName: String(process.env.KICKBASE_LEAGUE2_NAME || "187 ZWEITELIGABANDE").trim(),
  leagueId: String(process.env.KICKBASE_LEAGUE2_ID || "").trim() || null,
  // 🔥・liveticker in the "Bundesliga 2" category (created 22.12.2026).
  livetickerChannelId: "1585047878290907306",
  // No button toggle in v1: every member of the Discord "Liga 2" role is
  // ping-enabled for Liga-2 events, nobody else is in that channel anyway.
  notificationRoleId: "1585047564829335585",
  // null = completeness is judged relative to the managers discovered in
  // Liga 2. Set KICKBASE_LEAGUE2_MANAGER_TARGET to pin an absolute target.
  expectedManagers: (() => {
    const parsed = Number(process.env.KICKBASE_LEAGUE2_MANAGER_TARGET);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
  })(),
});

export const LEAGUE_CONTEXTS = Object.freeze([LEAGUE_1, LEAGUE_2]);

export function resolveLeagueContext(league) {
  if (!league) return LEAGUE_1;
  if (typeof league === "string") {
    return LEAGUE_CONTEXTS.find(context => context.key === league) || LEAGUE_1;
  }
  return league;
}

export function leagueStateKey(guildId, league) {
  return `${guildId}:${resolveLeagueContext(league).key}`;
}
