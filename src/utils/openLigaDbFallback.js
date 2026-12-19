/**
 * Free, rate-conscious fallback for Bundesliga goals when ESPN is unavailable
 * or reports no usable goal events. OpenLigaDB does not provide authoritative
 * assists, red cards or injury events; do not invent them.
 *
 * The current season is identified by its START year (2026 for 2026/27).
 * Source: https://api.openligadb.de/ (ODbL 1.0).
 */
const BASE = "https://api.openligadb.de";
const CACHE_MS = 3 * 60_000;
let cached = null;

export function bundesligaSeasonStart(dateYmd) {
  const year = Number(dateYmd.slice(0, 4));
  const month = Number(dateYmd.slice(4, 6));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Invalid Bundesliga date for OpenLigaDB.");
  }
  return month >= 7 ? year : year - 1;
}

function berlinYmd(dateString) {
  if (!dateString) return "";
  const d = new Date(dateString);
  if (!Number.isFinite(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${fields.year}${fields.month}${fields.day}`;
}

function matchDateYmd(match) {
  if (match?.matchDateTimeUTC) return berlinYmd(match.matchDateTimeUTC);
  // OpenLigaDB's local matchDateTime is expressed in the stadium's time zone.
  if (typeof match?.matchDateTime === "string") {
    return match.matchDateTime.slice(0, 10).replace(/-/g, "");
  }
  return "";
}

function numeric(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export function parseOpenLigaDbGoals(matches, dateYmd) {
  const parsed = [];
  if (!Array.isArray(matches)) return parsed;

  for (const match of matches) {
    if (matchDateYmd(match) !== dateYmd) continue;
    if (!match?.team1?.teamName || !match?.team2?.teamName || !match?.matchID) continue;
    const event = {
      id: `openligadb-${match.matchID}`,
      competitions: [{
        competitors: [
          { id: String(match.team1.teamId || "home"), homeAway: "home", team: { displayName: match.team1.teamName } },
          { id: String(match.team2.teamId || "away"), homeAway: "away", team: { displayName: match.team2.teamName } },
        ],
      }],
    };
    for (const goal of Array.isArray(match.goals) ? match.goals : []) {
      const home = numeric(goal.scoreTeam1);
      const away = numeric(goal.scoreTeam2);
      const name = String(goal.goalGetterName || "").trim();
      const minute = numeric(goal.matchMinute);
      // Do not publish unverified data with missing goalscorer/score.
      if (home === null || away === null || !name || !goal.goalID || minute === null) continue;
      parsed.push({
        event,
        action: {
          kind: "goal",
          playerName: name,
          scorer: name,
          assist: null,
          score: `${home}:${away}`,
          minute: String(minute),
          ownGoal: goal.isOwnGoal === true,
          penalty: goal.isPenalty === true,
          source: "OpenLigaDB",
          key: `openligadb-${match.matchID}:goal:${goal.goalID}`,
          sort: Date.parse(match.matchDateTimeUTC || match.matchDateTime) + minute * 60_000,
        },
      });
    }
  }
  return parsed.sort((a, b) => a.action.sort - b.action.sort);
}

export async function fetchOpenLigaDbGoals(dateYmd, fetchJson) {
  const season = bundesligaSeasonStart(dateYmd);
  if (cached?.dateYmd === dateYmd && cached.expiresAt > Date.now()) return cached.events;
  // Cache recognized fixtures for at most three minutes; verify the date.
  // The compact current matchday endpoint is a much smaller request and
  // remains useful when the full season response returns a server error.
  let matches;
  try {
    const current = await fetchJson(`${BASE}/getmatchdata/bl1`);
    if (Array.isArray(current) && current.some(match => matchDateYmd(match) === dateYmd)) matches = current;
  } catch { /* full-season fallback below */ }
  if (!matches) matches = await fetchJson(`${BASE}/getmatchdata/bl1/${season}`);
  if (!Array.isArray(matches)) throw new Error("OpenLigaDB returned invalid Bundesliga match data");
  const events = parseOpenLigaDbGoals(matches, dateYmd);
  cached = { dateYmd, expiresAt: Date.now() + CACHE_MS, events };
  return events;
}

/**
 * Stable cross-provider identity: within the same match each incremental
 * score is unique. Map common DE/EN club naming differences explicitly.
 */
export function canonicalBundesligaClub(name) {
  const value = String(name || "").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
  const matchers = [
    ["bayern", /\bbayern\b/], ["dortmund", /\bdortmund\b/],
    ["leverkusen", /\bleverkusen\b/], ["leipzig", /\bleipzig\b/],
    ["freiburg", /\bfreiburg\b/], ["hoffenheim", /\bhoffenheim\b/],
    ["frankfurt", /\bfrankfurt\b/], ["bremen", /\bbremen\b/],
    ["mainz", /\bmainz\b/], ["union", /\bunion\b/],
    ["stuttgart", /\bstuttgart\b/], ["augsburg", /\baugsburg\b/],
    ["gladbach", /\bgladbach\b|\bmonchengladbach\b/],
    ["schalke", /\bschalke\b/], ["paderborn", /\bpaderborn\b/],
    ["koln", /\bcologne\b|\bkoln\b|\bkoeln\b/],
    ["hamburg", /\bhamburg\b|\bhsv\b/], ["elversberg", /\belversberg\b/],
    ["wolfsburg", /\bwolfsburg\b/], ["stpauli", /\bst pauli\b/],
    ["heidenheim", /\bheidenheim\b/],
  ];
  return matchers.find(([, pattern]) => pattern.test(value))?.[0] || value;
}

export function semanticGoalKey(dateYmd, homeName, awayName, score) {
  if (!/^\d{8}$/.test(dateYmd) || !/^\d+:\d+$/.test(String(score || ""))) return null;
  return `KBBGOALSEM:${dateYmd}:${canonicalBundesligaClub(homeName)}:${canonicalBundesligaClub(awayName)}:${score}`;
}

