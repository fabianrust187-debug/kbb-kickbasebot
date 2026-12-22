import crypto from "crypto";
import { advanceBundesligaGoalScore } from "./bundesligaGoalScore.js";
import {
  fetchOpenLigaDbGoals,
  semanticGoalKey,
} from "./openLigaDbFallback.js";
import { buildKbbEmbed } from "./embeds.js";
import { getManagers } from "./managerStore.js";
import {
  findOwnerInOwnershipSnapshot,
  getReliableKickbaseOwnership,
} from "./kickbaseOwnershipReliable.js";
import {
  applyManagerAliases,
  normalizeManagerKey,
  resolveManagerAlias,
} from "./managerAliases.js";

const ESPN_LEAGUE = "ger.1";
// Both are publicly accessible ESPN site endpoints. Prefer the web service
// when the original endpoint returns a provider error at the hosting site.
const ESPN_HOSTS = ["site.web.api.espn.com", "site.api.espn.com"];
const SCOREBOARD_BASE = `https://${ESPN_HOSTS[0]}/apis/site/v2/sports/soccer/${ESPN_LEAGUE}/scoreboard`;
const SUMMARY_BASE = `https://${ESPN_HOSTS[0]}/apis/site/v2/sports/soccer/${ESPN_LEAGUE}/summary`;
const espnBlockedUntil = new Map();
const ESPN_BACKOFF_MS = 5 * 60_000;
const CHANNEL_ID = process.env.KBB_GOAL_CHANNEL_ID || "1522249187666952254";
const POLL_MS = Math.max(20_000, Number(process.env.KBB_GOAL_FEED_INTERVAL_MS || 30_000));
const TIMEOUT_MS = Math.max(3_000, Number(process.env.KBB_GOAL_FEED_TIMEOUT_MS || 10_000));
const GOAL_SETTLE_MS = Math.max(15_000, Number(process.env.KBB_GOAL_SETTLE_MS || 30_000));
const INJURY_SETTLE_MS = Math.max(10_000, Number(process.env.KBB_INJURY_SETTLE_MS || 20_000));
const MARKER = "KBBLIVE5:";
const OLD_MARKERS = ["KBBLIVE4:", "KBBLIVE3:", "KBBLIVE2:", "KBBLIVE:", "KBBGOAL:"];
const SEMANTIC_MARKER = "KBBGOALSEM:";
const RED_POINTS = -75;
const YELLOW_RED_POINTS = -50;
const HISTORY_SCAN_LIMIT = 100;
const HISTORY_SCAN_PAGES = 5;
// A slow or incomplete Kickbase ownership API must never permanently silence
// the Bundesliga ticker. Briefly wait for a healthy snapshot, then publish
// verified ESPN events with explicitly limited owner information.
const OWNER_GRACE_MS = Math.max(15_000, Number(process.env.KBB_GOAL_OWNER_GRACE_MS || 60_000));
const OWNER_LOOKUP_TIMEOUT_MS = Math.max(5_000, Number(process.env.KBB_GOAL_OWNER_TIMEOUT_MS || 15_000));

const states = new Map();
const runningGuilds = new Set();
const managerMapCache = new Map();

// League contexts arrive from bot.js (see leagueContext.js). State and the
// running guard are keyed by guild + league so a second league on the same
// server gets a fully separate feed instance. Without a context, every key
// and channel below falls back to the historical Liga-1 behaviour. This is
// intentionally self-contained (no import) because the recovery tests load
// this file in isolation.
function feedKey(guildId, league) {
  return `${guildId}:${league?.key || "liga1"}`;
}

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function escapeDiscord(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/([*_~`>|])/g, "\\$1");
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function cleanEventPlayerName(value) {
  return String(value || "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+with\s+(?:an?\s+)?(?:headed\s+)?(?:pass|cross|header|shot).*$/i, "")
    .replace(/\s+(?:after|following)\s+(?:an?\s+).+$/i, "")
    .replace(/\s+from\s+(?:an?\s+)?(?:headed\s+)?(?:pass|cross).*$/i, "")
    .trim();
}

function berlinDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}${map.month}${map.day}`;
}

function scoreboardUrl() {
  const url = new URL(SCOREBOARD_BASE);
  url.searchParams.set("dates", berlinDate());
  return url.toString();
}

function summaryUrl(eventId) {
  const url = new URL(SUMMARY_BASE);
  url.searchParams.set("event", String(eventId));
  return url.toString();
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}


async function fetchEspnJson(url) {
  const failures = [];
  for (const host of ESPN_HOSTS) {
    if ((espnBlockedUntil.get(host) || 0) > Date.now()) {
      failures.push(host + ": cooldown");
      continue;
    }
    const candidate = new URL(url);
    candidate.hostname = host;
    try {
      const json = await fetchJson(candidate.toString());
      if (!json || typeof json !== "object" || Array.isArray(json)
        || (candidate.pathname.endsWith("/scoreboard") && !Array.isArray(json.events))) {
        throw new Error("Invalid ESPN response");
      }
      espnBlockedUntil.delete(host);
      return json;
    } catch (error) {
      // Do not hammer a provider returning Forbidden or rate limits.
      if (error?.status === 403 || error?.status === 429) espnBlockedUntil.set(host, Date.now() + ESPN_BACKOFF_MS);
      failures.push(host + ": " + (error?.message || "request failed"));
    }
  }
  throw new Error(failures.join("; ") || "No ESPN endpoint available");
}

function releaseCommit() {
  const commit = String(process.env.KBB_RELEASE_COMMIT || "");
  return /^[0-9a-f]{40}$/.test(commit) ? commit : "local";
}

function competition(event) {
  return Array.isArray(event?.competitions) ? event.competitions[0] || null : null;
}

function teams(event) {
  const list = Array.isArray(competition(event)?.competitors) ? competition(event).competitors : [];
  const home = list.find(item => item?.homeAway === "home") || list[0] || null;
  const away = list.find(item => item?.homeAway === "away") || list[1] || null;
  const map = item => ({
    id: String(item?.id ?? item?.team?.id ?? "").trim() || null,
    name: String(item?.team?.displayName ?? item?.team?.shortDisplayName ?? item?.team?.name ?? "Unbekannt").trim(),
  });
  return { home: map(home), away: map(away) };
}

function isLive(event) {
  const type = event?.status?.type || {};
  return type.state === "in" && type.completed !== true;
}

function isCompleted(event) {
  const type = event?.status?.type || {};
  return type.completed === true || type.state === "post";
}

function minute(value) {
  const raw = String(value || "");
  const match = raw.match(/(\d+)(?:\D+\+\D*(\d+))?/);
  if (!match) return { base: 999, added: 0, display: "?", valid: false };
  const base = Number(match[1]);
  const added = Number(match[2] || 0);
  return { base, added, display: added ? `${base}+${added}` : String(base), valid: true };
}

function sortValue(actionMinute, period = 0, index = 0) {
  return Number(period || 0) * 100000 + actionMinute.base * 100 + actionMinute.added + index / 1000;
}

function itemText(item) {
  return [
    item?.shortText,
    item?.text,
    item?.description,
    typeof item?.commentary === "string" ? item.commentary : null,
    item?.type?.text,
    item?.type?.displayName,
    item?.type?.name,
  ].filter(Boolean).join(" ").trim();
}

function participants(item) {
  const result = [];
  for (const source of [item?.participants, item?.athletesInvolved, item?.athletes]) {
    if (Array.isArray(source)) result.push(...source);
  }
  return result;
}

function participantName(participant) {
  if (!participant) return "";
  return cleanEventPlayerName(
    participant?.athlete?.displayName
      ?? participant?.athlete?.fullName
      ?? participant?.athlete?.shortName
      ?? participant?.displayName
      ?? participant?.fullName
      ?? participant?.shortName
      ?? participant?.name
      ?? participant?.text
      ?? "",
  );
}

function participantRole(participant) {
  const type = participant?.type;
  return normalize(
    typeof type === "string"
      ? type
      : type?.text ?? type?.name ?? type?.displayName ?? type?.abbreviation ?? participant?.role?.name ?? participant?.role ?? "",
  );
}

function allEntries(summary, event) {
  const sources = [
    ["scoringPlays", summary?.scoringPlays],
    ["keyEvents", summary?.keyEvents],
    ["header", summary?.header?.competitions?.[0]?.details],
    ["details", summary?.details],
    ["competition", competition(event)?.details],
    ["commentary", Array.isArray(summary?.commentary) ? summary.commentary : summary?.commentary?.items],
    ["commentary", summary?.plays],
  ];
  const result = [];
  let index = 0;
  for (const [source, list] of sources) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      // ESPN's live commentary wraps the typed event in `play`; its outer
      // row carries the display clock and narrative. Parse the actual play,
      // not a generic shot or a later VAR comment as a separate goal.
      if (source === "commentary" && item.play && typeof item.play === "object") {
        result.push({ item: { ...item.play, text: item.play.text || item.text,
          clock: item.play.clock || item.time }, source: "commentaryPlay", index: index++ });
      } else {
        result.push({ item, source, index: index++ });
      }
    }
  }
  return result;
}

function sourceScore(source) {
  if (source === "scoringPlays") return 70;
  if (source === "keyEvents") return 60;
  if (source === "commentaryPlay") return 45;
  if (source === "header") return 50;
  if (source === "details") return 40;
  if (source === "competition") return 30;
  return 20;
}

function entryScore(entry) {
  const item = entry.item;
  let score = sourceScore(entry.source);
  if (participants(item).length) score += 15;
  if (minute(item?.clock?.displayValue ?? item?.clock).valid) score += 5;
  if (String(item?.team?.id ?? "").trim()) score += 5;
  if (num(item?.homeScore) !== null && num(item?.awayScore) !== null) score += 20;
  return score;
}

function stableKey(eventId, kind, identity) {
  const hash = crypto.createHash("sha1")
    .update(`${eventId}|${kind}|${identity}`)
    .digest("hex")
    .slice(0, 20);
  return `${eventId}:${kind}:${hash}`;
}

function parseAssist(raw) {
  const text = String(raw || "");
  const patterns = [
    /assisted\s+by\s+(.+?)(?:[.;](?:\s|$)|$)/i,
    /assist(?:ed)?\s*(?:by|:)\s*(.+?)(?:[.;](?:\s|$)|$)/i,
    /vorlage\s*(?:von|:)\s*(.+?)(?:[.;](?:\s|$)|$)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return cleanEventPlayerName(match[1]);
  }
  return null;
}

function fieldAssist(item) {
  const candidates = [
    item?.assist,
    item?.assistedBy,
    item?.assistBy,
    Array.isArray(item?.assists) ? item.assists[0] : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const cleaned = cleanEventPlayerName(candidate);
      if (cleaned) return cleaned;
    }
    const name = participantName(candidate);
    if (name) return name;
  }
  return null;
}

function goalPeople(item, source) {
  const list = participants(item);
  let scorer = list.find(participant => {
    const role = participantRole(participant);
    return (role.includes("scor") || role.includes("goal")) && !role.includes("assist");
  });
  if (!scorer) scorer = list.find(participant => Number(participant?.order) === 1) || list[0] || null;

  const assistParticipant = list.find(participant => participantRole(participant).includes("assist")) || null;
  const raw = itemText(item);
  // Verified on the 18 Dec Bundesliga ESPN match summary: keyEvents and
  // header details both have two roleless participants in scorer/assist
  // order. Typed commentary plays use the same structure. Only accept this
  // for explicitly identified goals from these sources (not generic shots).
  const ordered = Array.isArray(item?.participants) && item.participants.length
    ? item.participants : Array.isArray(item?.athletesInvolved) ? item.athletesInvolved : [];
  const typedGoal = item?.scoringPlay === true || /^goal(?:\s*-|$)/i.test(String(item?.type?.text || ""));
  const orderedAssist = ["keyEvents", "header", "commentaryPlay"].includes(source) && typedGoal && ordered.length === 2
    && ordered.every(p => !participantRole(p))
    && !item?.ownGoal && !item?.penalty && !item?.penaltyKick
    && !/own goal|penalty/i.test(raw)
    && normalize(participantName(ordered[0])) === normalize(participantName(scorer))
    && normalize(participantName(ordered[0])) !== normalize(participantName(ordered[1]))
    ? participantName(ordered[1]) : null;
  let scorerName = participantName(scorer);
  if (!scorerName) {
    const match = raw.match(/^\s*([^,.]+?)\s+Goal/i);
    scorerName = cleanEventPlayerName(match?.[1] || "") || "Unbekannter Torschütze";
  }

  return {
    scorer: cleanEventPlayerName(scorerName),
    assist: item?.ownGoal || item?.penalty || item?.penaltyKick || /own goal|penalty/i.test(raw)
      ? null : participantName(assistParticipant) || fieldAssist(item)
      || [item?.text, item?.description, item?.commentary, item?.shortText].map(parseAssist).find(Boolean)
      || orderedAssist || null,
  };
}

function goalActions(summary, event) {
  const eventId = String(event?.id || "event");
  const entries = allEntries(summary, event);
  const groups = new Map();
  const matchTeams = teams(event);

  for (const entry of entries) {
    const item = entry.item;
    const rawType = normalize(item?.type?.text ?? item?.type?.name ?? item?.type?.displayName ?? "");
    const rawText = normalize(itemText(item));
    const isGoal = item?.scoringPlay === true || rawType === "goal" || /^goal\s*-/i.test(String(item?.type?.text || "")) || rawType.includes("goal scored");
    if (!isGoal || item?.shootout === true) continue;

    const people = goalPeople(item, entry.source);
    const m = minute(item?.clock?.displayValue ?? item?.clock);
    const nameKey = normalize(item?.team?.displayName || item?.team?.name);
    const namedTeam = nameKey && [matchTeams.home, matchTeams.away].filter(team => normalize(team.name) === nameKey);
    const teamId = String(item?.team?.id ?? "").trim() || (namedTeam?.length === 1 ? namedTeam[0].id : null);
    const scorerKey = normalize(people.scorer);
    const identity = `${m.display}|${scorerKey || teamId || rawText}`;
    const candidate = {
      entry,
      people,
      m,
      teamId,
      homeScore: num(item?.homeScore),
      awayScore: num(item?.awayScore),
      ownGoal: item?.ownGoal === true || rawType.includes("own goal") || rawText.includes("own goal"),
      penalty: item?.penaltyKick === true || item?.penalty === true || rawType.includes("penalty"),
      period: num(item?.period?.number ?? item?.period) || 0,
      quality: entryScore(entry) + (people.assist ? 20 : 0),
    };

    const existing = groups.get(identity);
    if (!existing) {
      groups.set(identity, candidate);
      continue;
    }

    const richer = candidate.quality > existing.quality ? candidate : existing;
    const poorer = richer === candidate ? existing : candidate;
    richer.people = {
      scorer: richer.people.scorer || poorer.people.scorer,
      assist: richer.people.assist || poorer.people.assist,
    };
    if (richer.homeScore === null && poorer.homeScore !== null) richer.homeScore = poorer.homeScore;
    if (richer.awayScore === null && poorer.awayScore !== null) richer.awayScore = poorer.awayScore;
    // A lower-priority event can contain the correct own-goal flag, even when
    // a higher-priority scoring event has better participants/assists.
    richer.ownGoal = richer.ownGoal || poorer.ownGoal;
    richer.penalty = richer.penalty || poorer.penalty;
    if (!richer.teamId && poorer.teamId) richer.teamId = poorer.teamId;
    if (!richer.period && poorer.period) richer.period = poorer.period;
    groups.set(identity, richer);
  }

  for (const entry of entries) {
    const raw = itemText(entry.item);
    const item = entry.item;
    const assist = fieldAssist(item)
      || [item?.text, item?.description, item?.commentary, item?.shortText].map(parseAssist).find(Boolean);
    // A shot or chance in the same minute is not evidence for a goal assist.
    if (!assist || !(item?.scoringPlay === true || /\bgoal\b/i.test(raw) && !/goal kick|no goal|disallowed|goal cancelled/i.test(raw))) continue;
    const m = minute(item?.clock?.displayValue ?? item?.clock ?? item?.time?.displayValue);
    if (!m.valid) continue;
    const teamId = String(item?.team?.id ?? "").trim();
    const sameMinute = [...groups.values()].filter(group => group.m.display === m.display
      && !group.ownGoal && !group.penalty
      && (!teamId || !group.teamId || group.teamId === teamId)
      && normalize(assist) !== normalize(group.people.scorer)
      && (item?.scoringPlay === true || normalize(raw).includes(normalize(group.people.scorer))));
    if (sameMinute.length !== 1) continue;
    if (!sameMinute[0].people.assist) sameMinute[0].people.assist = assist;
  }

  const ordered = [...groups.entries()].sort((a, b) =>
    // Soccer clocks are absolute match minutes; header/scoreboard events
    // occasionally omit period. Never sort a 66th-minute goal before 13'.
    sortValue(a[1].m, 0, a[1].entry.index)
      - sortValue(b[1].m, 0, b[1].entry.index));
  let scoreState = { home: 0, away: 0 };

  return ordered.map(([identity, group]) => {
    const updated = advanceBundesligaGoalScore(scoreState, group, matchTeams);
    scoreState = { home: updated.home, away: updated.away };

    if (updated.conflict) {
      console.warn(
        `⚠️ Bundesliga score mismatch in ${eventId} at ${group.m.display}': `
        + `ESPN reported ${group.homeScore}:${group.awayScore}, `
        + `credited team ${group.teamId} => ${updated.home}:${updated.away}`,
      );
    } else if (!updated.verified) {
      console.warn(`⚠️ Bundesliga goal ${eventId} at ${group.m.display}': no trustworthy scoring team/score`);
    }

    return {
      kind: "goal",
      playerName: group.people.scorer,
      scorer: group.people.scorer,
      assist: group.ownGoal || group.penalty || normalize(group.people.assist) === normalize(group.people.scorer) ? null : group.people.assist || null,
      score: updated.verified ? `${updated.home}:${updated.away}` : "?:?",
      minute: group.m.display,
      ownGoal: group.ownGoal,
      penalty: group.penalty,
      key: stableKey(eventId, "goal", identity),
      sort: sortValue(group.m, group.period, group.entry.index),
    };
  });
}

function cardKind(item) {
  const raw = normalize(itemText(item));
  const type = normalize(item?.type?.text ?? item?.type?.name ?? "");
  if (
    item?.yellowRedCard === true
    || item?.secondYellow === true
    || raw.includes("second yellow")
    || raw.includes("yellow red")
    || type.includes("second yellow")
  ) return "yellow-red";
  if (item?.redCard === true || raw.includes("red card") || type.includes("red card")) return "red";
  return null;
}

function cardPlayer(item) {
  const list = participants(item);
  const participant = list.find(value => /player|card|recipient/.test(participantRole(value))) || list[0] || item?.athlete;
  const direct = participantName(participant);
  if (direct) return direct;
  const raw = itemText(item);
  const match = raw.match(/^([^,.]+?)\s+\([^)]+\)\s+is shown the (?:red|second yellow) card/i)
    || raw.match(/([^.;]+?)\s+is shown the (?:red|second yellow) card/i);
  return cleanEventPlayerName(match?.[1] || "") || null;
}

function cardActions(summary, event) {
  const eventId = String(event?.id || "event");
  const groups = new Map();
  for (const entry of allEntries(summary, event)) {
    const kind = cardKind(entry.item);
    if (!kind) continue;
    const playerName = cardPlayer(entry.item);
    if (!playerName) continue;
    const m = minute(entry.item?.clock?.displayValue ?? entry.item?.clock);
    const identity = `${kind}|${normalize(playerName)}`;
    const candidate = {
      entry,
      kind,
      playerName,
      m,
      period: num(entry.item?.period?.number ?? entry.item?.period) || 0,
      quality: entryScore(entry) + (m.valid ? 100 : 0),
    };
    const old = groups.get(identity);
    if (!old || candidate.quality > old.quality) groups.set(identity, candidate);
  }

  return [...groups.entries()].map(([identity, candidate]) => ({
    kind: "card",
    cardKind: candidate.kind,
    playerName: candidate.playerName,
    minute: candidate.m.display,
    pointsPenalty: candidate.kind === "yellow-red" ? YELLOW_RED_POINTS : RED_POINTS,
    key: stableKey(eventId, "card", identity),
    sort: sortValue(candidate.m, candidate.period, candidate.entry.index),
  }));
}

function injurySub(item) {
  const raw = normalize(itemText(item));
  const type = normalize(item?.type?.text ?? item?.type?.name ?? "");
  const substitution = item?.substitution === true || type.includes("substitution") || raw.startsWith("substitution");
  return substitution && [
    "injury",
    "injured",
    "unable to continue",
    "cannot continue",
    "forced off",
    "concussion",
    "medical",
    "verletz",
  ].some(signal => raw.includes(signal));
}

function injuredPlayer(item) {
  const list = participants(item);
  const outgoing = list.find(participant => /out|off|replaced/.test(participantRole(participant)));
  const direct = participantName(outgoing);
  if (direct) return direct;
  const raw = itemText(item);
  for (const pattern of [
    /replaces\s+(.+?)\s+(?:because of|due to|following)\s+(?:an?\s+)?injury/i,
    /(.+?)\s+(?:is|was)\s+(?:unable to continue|forced off)/i,
  ]) {
    const match = raw.match(pattern);
    if (match?.[1]) return cleanEventPlayerName(match[1]);
  }
  return null;
}

function injuryActions(summary, event) {
  const eventId = String(event?.id || "event");
  const groups = new Map();

  for (const entry of allEntries(summary, event)) {
    if (!injurySub(entry.item)) continue;
    const playerName = injuredPlayer(entry.item);
    if (!playerName) continue;

    const m = minute(entry.item?.clock?.displayValue ?? entry.item?.clock);
    // A player can only have one injury-forced substitution in the same match.
    // ESPN may expose it once without a clock and again with the real minute.
    // Therefore the semantic identity intentionally excludes the minute.
    const identity = normalize(playerName);
    const candidate = {
      entry,
      playerName,
      m,
      period: num(entry.item?.period?.number ?? entry.item?.period) || 0,
      quality: entryScore(entry) + (m.valid ? 100 : 0),
    };

    const old = groups.get(identity);
    if (!old || candidate.quality > old.quality) groups.set(identity, candidate);
  }

  return [...groups.entries()].map(([identity, candidate]) => ({
    kind: "injury",
    playerName: candidate.playerName,
    minute: candidate.m.display,
    key: stableKey(eventId, "injury", identity),
    sort: sortValue(candidate.m, candidate.period, candidate.entry.index),
  }));
}

function actions(summary, event) {
  return [
    ...goalActions(summary, event),
    ...cardActions(summary, event),
    ...injuryActions(summary, event),
  ].sort((a, b) => a.sort - b.sort);
}

async function hydrate(channel, botId) {
  const seen = new Set();
  const goalMessages = new Map();
  let before;
  for (let page = 0; page < HISTORY_SCAN_PAGES; page++) {
    const messages = await channel.messages.fetch({
      limit: HISTORY_SCAN_LIMIT,
      ...(before ? { before } : {}),
    }).catch(() => null);
    if (!messages?.size) break;
    const batch = [...messages.values()];
    for (const message of batch) {
      if (message.author?.id !== botId) continue;
      for (const embed of message.embeds || []) {
        const footer = String(embed?.footer?.text || "");
        const semanticPosition = footer.indexOf(SEMANTIC_MARKER);
        if (semanticPosition >= 0) {
          const semantic = footer.slice(semanticPosition).trim().split(/\s+/)[0];
          seen.add(semantic);
          // Keep the newest current-day message for a goal. This allows
          // updating a missing assist instead of re-posting the goal.
          if (!goalMessages.has(semantic) && semantic.startsWith(`${SEMANTIC_MARKER}${berlinDate()}:`)) {
            goalMessages.set(semantic, {
              messageId: message.id,
              hasAssist: /(?:^|\n)🎯\s*Vorlage\s*:/i.test(String(embed.description || "")),
              assist: String(embed.description || "").match(/🎯\s*Vorlage:\s*\*\*([^*]+)\*\*/i)?.[1] || null,
            });
          }
        }
        for (const prefix of [MARKER, ...OLD_MARKERS]) {
          const pos = footer.indexOf(prefix);
          if (pos < 0) continue;
          const value = footer.slice(pos + prefix.length).trim().split(/\s+/)[0];
          if (value) seen.add(value);
        }
      }
    }
    const oldest = batch.sort((a, b) => a.createdTimestamp - b.createdTimestamp)[0];
    before = oldest?.id;
    if (!before || messages.size < HISTORY_SCAN_LIMIT) break;
  }
  return { seen, goalMessages };
}

function addConfirmedAssistToMessage(original, action, ownership, managerMap) {
  if (!action?.assist || action.ownGoal) return null;
  const previous = original?.embeds?.[0];
  const previousEmbed = previous?.toJSON?.() || previous;
  const description = String(previousEmbed?.description || "");
  if (!description || /(?:^|\n)🎯\s*Vorlage\s*:/i.test(description)) return null;

  const owner = ownership?.ok
    ? findOwnerInOwnershipSnapshot(action.assist, ownership)
    : null;
  const tag = ownerTag(owner, managerMap);
  const assistLine = `🎯 Vorlage: **${escapeDiscord(action.assist)}**${tag.text}`;

  // Never replace the scorer, original match, score, timestamp or dedup footer.
  const lines = description.split("\n");
  const goalLineIndex = lines.findIndex(line => line.includes("⚽") && line.includes("durch"));
  if (goalLineIndex < 0) return null;
  lines.splice(goalLineIndex + 1, 0, assistLine);
  const revised = lines.join("\n")
    .replace("ℹ️ Quelle: OpenLigaDB (Ersatzquelle, ohne bestätigte Vorlagen)",
      "ℹ️ Tor: OpenLigaDB • Vorlage: ESPN")
    .replace("ℹ️ Tor: OpenLigaDB • Vorlage nicht bestätigt",
      "ℹ️ Tor: OpenLigaDB • Vorlage: ESPN");
  return { embed: { ...previousEmbed, description: revised }, assist: action.assist };
}

async function ownershipWithTimeout(league = null) {
  let timer;
  try {
    return await Promise.race([
      getReliableKickbaseOwnership(league ? { league } : {}),
      new Promise(resolve => {
        timer = setTimeout(() => resolve({
          ok: false,
          code: "OWNER_TIMEOUT",
          error: `Besitzerabfrage dauerte länger als ${OWNER_LOOKUP_TIMEOUT_MS}ms`,
          players: [],
        }), OWNER_LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function discordManagerMap(guild) {
  const cached = managerMapCache.get(guild.id);
  if (cached && cached.expiresAt > Date.now()) return cached.map;

  const map = new Map();
  for (const manager of getManagers(guild.id)) {
    const member = guild.members.cache.get(manager.userId)
      || await guild.members.fetch(manager.userId).catch(() => null);
    if (!member) continue;

    for (const name of [
      manager.username,
      member.displayName,
      member.nickname,
      member.user?.username,
      member.user?.globalName,
    ].filter(Boolean)) {
      const key = normalizeManagerKey(name);
      if (!key) continue;
      if (map.has(key) && map.get(key) !== manager.userId) map.set(key, null);
      else if (!map.has(key)) map.set(key, manager.userId);
    }
  }

  applyManagerAliases(map);
  managerMapCache.set(guild.id, { map, expiresAt: Date.now() + 5 * 60_000 });
  return map;
}

function ownerTag(playerOwner, managerMap) {
  if (!playerOwner?.managerName) return { text: "", userId: null };
  const userId = managerMap.get(normalizeManagerKey(playerOwner.managerName))
    || resolveManagerAlias(playerOwner.managerName);
  return userId
    ? { text: ` (<@${userId}>)`, userId }
    : { text: ` (**${escapeDiscord(playerOwner.managerName)}**)`, userId: null };
}

function semanticActionKey(event, action) {
  if (action.kind !== "goal") return null;
  const match = teams(event);
  return semanticGoalKey(berlinDate(), match.home.name, match.away.name, action.score);
}

function buildPost(event, action, ownership, managerMap, { degraded = false, leagueLabel = "187 KICKBASEBANDE" } = {}) {
  const match = teams(event);
  const playerOwner = findOwnerInOwnershipSnapshot(action.playerName, ownership);
  const tag = ownerTag(playerOwner, managerMap);
  const ownershipWarning = degraded
    ? "⚠️ Kickbase-Besitzerabgleich vorübergehend eingeschränkt; Manager-Markierungen können fehlen."
    : null;

  if (action.kind === "goal") {
    const assistOwner = action.assist
      ? findOwnerInOwnershipSnapshot(action.assist, ownership)
      : null;
    const assistTag = ownerTag(assistOwner, managerMap);
    const flags = [
      action.penalty ? "Elfmeter" : null,
      // An own goal is already prominently marked in the goal headline.
    ].filter(Boolean);

    return {
      embed: buildKbbEmbed({
        title: "🚨 TOR IN DER BUNDESLIGA!",
        description: [
          action.ownGoal
            ? `## ⚽ **${action.score} – Eigentor durch ${escapeDiscord(action.scorer)}**${tag.text}`
            : `## ⚽ **${action.score} durch ${escapeDiscord(action.scorer)}**${tag.text}`,
          action.assist ? `🎯 Vorlage: **${escapeDiscord(action.assist)}**${assistTag.text}` : null,
          flags.length ? `ℹ️ ${flags.join(" • ")}` : null,
          ownershipWarning,
          action.source === "OpenLigaDB"
            ? (action.assist ? "ℹ️ Tor: OpenLigaDB • Vorlage: ESPN" : "ℹ️ Tor: OpenLigaDB • Vorlage nicht bestätigt")
            : null,
          "",
          `**${escapeDiscord(match.home.name)} ${action.score} ${escapeDiscord(match.away.name)}**`,
          `⏱️ **${action.minute}. Minute**`,
        ].filter(Boolean).join("\n"),
        footer: `${leagueLabel} • LIVE • ${MARKER}${action.key}${semanticActionKey(event, action) ? ` • ${semanticActionKey(event, action)}` : ""}`,
      }),
      mentions: [...new Set([tag.userId, assistTag.userId].filter(Boolean))],
      playerOwner,
      assistOwner,
    };
  }

  if (action.kind === "card") {
    const yellowRed = action.cardKind === "yellow-red";
    return {
      embed: buildKbbEmbed({
        title: yellowRed ? "🟨🟥 GELB-ROT!" : "🟥 ROTE KARTE!",
        description: [
          `## ${yellowRed ? "🟨🟥" : "🟥"} **${yellowRed ? "GELB-ROTE KARTE" : "ROTE KARTE"} für ${escapeDiscord(action.playerName)}**${tag.text}`,
          `💥 Kickbase-Kartenwertung: **${action.pointsPenalty} Punkte**`,
          Number.isFinite(playerOwner?.livePoints)
            ? `📊 Aktuelle Kickbase-Livepunkte: **${playerOwner.livePoints}**`
            : null,
          ownershipWarning,
          "",
          `**${escapeDiscord(match.home.name)} vs. ${escapeDiscord(match.away.name)}**`,
          `⏱️ **${action.minute}. Minute**`,
        ].filter(Boolean).join("\n"),
        footer: `${leagueLabel} • LIVE • ${MARKER}${action.key}`,
      }),
      mentions: tag.userId ? [tag.userId] : [],
      playerOwner,
      assistOwner: null,
    };
  }

  return {
    embed: buildKbbEmbed({
      title: "🚑 VERLETZUNGSBEDINGTE AUSWECHSLUNG",
      description: [
        `## 🚑 **${escapeDiscord(action.playerName)}**${tag.text}`,
        "Der Spieler musste laut Live-Daten **verletzungsbedingt ausgewechselt** werden.",
        ownershipWarning,
        "",
        `**${escapeDiscord(match.home.name)} vs. ${escapeDiscord(match.away.name)}**`,
        `⏱️ **${action.minute}. Minute**`,
        "",
        "ℹ️ Art und Schwere der Verletzung werden nicht geraten.",
      ].join("\n"),
      footer: `${leagueLabel} • LIVE • ${MARKER}${action.key}`,
    }),
    mentions: tag.userId ? [tag.userId] : [],
    playerOwner,
    assistOwner: null,
  };
}

function preferRicherInjury(oldAction, newAction) {
  if (!oldAction) return newAction;
  const oldMinute = minute(oldAction.minute);
  const newMinute = minute(newAction.minute);
  if (!oldMinute.valid && newMinute.valid) return newAction;
  if (oldMinute.valid && !newMinute.valid) return oldAction;
  return newAction;
}

async function processGuild(guild, league = null) {
  const stateKey = feedKey(guild.id, league);
  if (runningGuilds.has(stateKey)) return;
  runningGuilds.add(stateKey);

  try {
    const channelId = league?.livetickerChannelId || CHANNEL_ID;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased?.() || !channel?.messages?.fetch) return;

    let state = states.get(stateKey);
    if (!state) {
      state = {
        hydrated: false,
        seen: new Set(),
        initializedEvents: new Set(),
        pendingGoals: new Map(),
        pendingInjuries: new Map(),
        // Original messages are edited if the Kickbase owner index recovers.
        pendingOwnershipEdits: new Map(),
        goalMessages: new Map(),
        ownershipUnavailableSince: null,
      };
      states.set(stateKey, state);
    }

    if (!state.hydrated) {
      const recovered = await hydrate(channel, guild.client.user?.id);
      state.seen = recovered.seen;
      state.goalMessages = recovered.goalMessages;
      state.hydrated = true;
      console.log(league
        ? `⚽ Bundesliga V5 recovery (${league.label}): ${state.seen.size} marker(s)`
        : `⚽ Bundesliga V5 recovery: ${state.seen.size} marker(s)`);
    }

    let board;
    try {
      board = await fetchEspnJson(scoreboardUrl());
      state.lastPollError = null;
    } catch (error) {
      // ESPN network outages are not a reason to suppress all Bundesliga goals.
      state.lastPollError = `ESPN: ${error?.message || error}`;
      console.warn(`⚠️ Bundesliga V5 ESPN scoreboard unavailable, checking OpenLigaDB: ${error?.message || error}`);
    }
    state.lastPollTime = new Date().toISOString();
    const games = Array.isArray(board?.events) ? board.events : [];
    if (!state.lastHeartbeatAt || Date.now() - state.lastHeartbeatAt >= 5 * 60_000) {
      state.lastHeartbeatAt = Date.now();
      const liveCount = games.filter(isLive).length;
      const completedCount = games.filter(isCompleted).length;
      console.log(`🏟️ Bundesliga V5 poll: date=${berlinDate()}, games=${games.length}, live=${liveCount}, completed=${completedCount}, pendingOwnerEdits=${state.pendingOwnershipEdits.size}`);
    }
    const ready = [];
    let espnParsedGoals = 0;
    let espnSummaryFailures = 0;
    let scoreboardGoalCount = 0;
    let fallbackGoalCount = 0;
    let fallbackPollOk = false;
    const espnVerifiedAssists = new Map();
    const espnGoalKeys = new Set();

    for (const event of games) {
      const eventId = String(event?.id || "").trim();
      if (!eventId) continue;
      // Also consider matches completed earlier TODAY. If the bot restarted
      // mid-match or was offline, missing events can be recovered once without
      // relying on having initialized this particular process earlier.
      if (!isLive(event) && !isCompleted(event)) continue;
      for (const competitor of competition(event)?.competitors || []) {
        const reportedScore = Number(competitor?.score);
        if (Number.isInteger(reportedScore) && reportedScore > 0) scoreboardGoalCount += reportedScore;
      }

      const summary = await fetchEspnJson(summaryUrl(eventId)).catch(error => {
        espnSummaryFailures++;
        console.warn(`⚠️ Bundesliga V5 summary ${eventId} unavailable; using scoreboard match details where available: ${error?.message || error}`);
        // The ESPN scoreboard embeds match event details on some games.
        // Do not drop the entire match just because /summary is unavailable.
        return {};
      });

      const current = actions(summary, event);
      espnParsedGoals += current.filter(action => action.kind === "goal").length;
      // Use a score-and-club-specific identity across providers. A late ESPN
      // assist can enrich an earlier OpenLigaDB goal without duplicates.
      for (const action of current) {
        if (action.kind !== "goal") continue;
        const semantic = semanticActionKey(event, action);
        if (semantic) espnGoalKeys.add(semantic);
        if (semantic && !action.ownGoal && action.assist) espnVerifiedAssists.set(semantic, { event, action });
      }
      const firstObservation = !state.initializedEvents.has(eventId);
      state.initializedEvents.add(eventId);

      if (firstObservation) {
        const notYetPublished = current.filter(action => !state.seen.has(action.key)).length;
        console.log(`♻️ Bundesliga V5 backfill ${eventId}: ${notYetPublished} unseen / ${current.length} total event(s)`);
      }

      for (const action of current) {
        const semantic = semanticActionKey(event, action);
        if (state.seen.has(action.key) || (semantic && state.seen.has(semantic))) {
          state.pendingGoals.delete(action.key);
          state.pendingInjuries.delete(action.key);
          continue;
        }

        if (action.kind === "goal") {
          const pending = state.pendingGoals.get(action.key);
          if (!pending) {
            state.pendingGoals.set(action.key, {
              firstSeenAt: Date.now(),
              event,
              action,
            });
            continue;
          }

          pending.event = event;
          pending.action = {
            ...pending.action,
            ...action,
            assist: action.assist || pending.action.assist || null,
          };

          const settled = Date.now() - pending.firstSeenAt >= GOAL_SETTLE_MS || isCompleted(event);
          if (settled) ready.push({ event: pending.event, action: pending.action });
          continue;
        }

        if (action.kind === "injury") {
          const pending = state.pendingInjuries.get(action.key);
          if (!pending) {
            state.pendingInjuries.set(action.key, {
              firstSeenAt: Date.now(),
              event,
              action,
            });
            continue;
          }

          pending.event = event;
          pending.action = preferRicherInjury(pending.action, action);
          const settled = Date.now() - pending.firstSeenAt >= INJURY_SETTLE_MS || isCompleted(event);
          if (settled) ready.push({ event: pending.event, action: pending.action });
          continue;
        }

        ready.push({ event, action });
      }
    }

    // When ESPN fails to provide any goal events for a Bundesliga matchday,
    // use OpenLigaDB as a second, free and keyless source. Its independent
    // event IDs are cross-deduplicated by match + incremental score.
    if (!games.length || espnSummaryFailures > 0 || espnParsedGoals < scoreboardGoalCount) {
      try {
        const fromOpenLiga = await fetchOpenLigaDbGoals(berlinDate(), fetchJson);
        let added = 0;
        for (const { event, action } of fromOpenLiga) {
          const semantic = semanticActionKey(event, action);
          if (state.seen.has(action.key) || (semantic && state.seen.has(semantic))) continue;
          // Prefer the richer ESPN goal already queued for settling.
          if (semantic && espnGoalKeys.has(semantic)) continue;
          const verifiedAssist = semantic ? espnVerifiedAssists.get(semantic)?.action?.assist : null;
          if (!action.ownGoal && verifiedAssist) action.assist = verifiedAssist;
          ready.push({ event, action });
          added++;
        }
        if (added) {
          console.warn(`🏟️ Bundesliga V5 OpenLigaDB fallback: ${added} missing goal(s), ESPN games=${games.length}, ESPN goals=${espnParsedGoals}/${scoreboardGoalCount}, summaryErrors=${espnSummaryFailures}`);
        }
        fallbackGoalCount = fromOpenLiga.length;
        fallbackPollOk = true;
        state.lastFallbackGoals = fromOpenLiga.length;
        state.lastFallbackError = null;
      } catch (error) {
        state.lastFallbackError = error?.message || String(error);
        console.warn(`⚠️ Bundesliga V5 OpenLigaDB fallback unavailable: ${state.lastFallbackError}`);
      }
    }

    // A successful network request is not sufficient if reported goals could
    // not be parsed. Emit a version-specific operational marker for health.
    const completeEspn = Boolean(board) && (games.length > 0 || fallbackPollOk) && espnParsedGoals >= scoreboardGoalCount && espnSummaryFailures === 0;
    const fallbackRecovered = fallbackPollOk && fallbackGoalCount > 0;
    if ((completeEspn || fallbackRecovered) && (!state.lastSourceHealthAt || Date.now() - state.lastSourceHealthAt >= 60_000)) {
      state.lastSourceHealthAt = Date.now();
      console.log(`KBB_TICKER_SOURCE_OK commit=${releaseCommit()} date=${berlinDate()} games=${games.length} goals=${espnParsedGoals} assists=${espnVerifiedAssists.size} fallback=${fallbackGoalCount}`);
    }

    const assistCorrections = [...espnVerifiedAssists.entries()].filter(([semantic, value]) => {
      const posted = state.goalMessages.get(semantic);
      return posted?.messageId && !posted.hasAssist && value.action.assist;
    });

    if (!ready.length && !state.pendingOwnershipEdits.size && !assistCorrections.length) return;

    const [ownership, managerMap] = await Promise.all([
      ownershipWithTimeout(league),
      discordManagerMap(guild),
    ]);

    // Populate verified late assists in existing OpenLigaDB posts. No new
    // message or notification ping; preserve the original goal footer and ID.
    for (const [semantic, confirmed] of assistCorrections) {
      const posted = state.goalMessages.get(semantic);
      try {
        const original = await channel.messages.fetch(posted.messageId);
        const patch = addConfirmedAssistToMessage(original, confirmed.action, ownership, managerMap);
        if (patch) {
          await original.edit({
            embeds: [patch.embed],
            allowedMentions: { users: [], parse: [] },
          });
        }
        // A missing patch is usually a message already enriched elsewhere.
        // Mark only if an assist is actually present, otherwise retry later.
        if (patch || original.embeds?.some(embed => /(?:^|\n)🎯\s*Vorlage\s*:/i.test(String(embed.description || "")))) {
          state.goalMessages.set(semantic, {
            ...posted,
            hasAssist: true,
            assist: patch?.assist || posted.assist || null,
          });
        }
        if (patch) console.log(`🎯 Bundesliga late assist added to existing goal: ${patch.assist}`);
      } catch (error) {
        console.warn(`⚠️ Bundesliga late assist could not be added for ${semantic}: ${error?.message || error}`);
      }
    }

    // If the original post had to go out without full Kickbase owners, edit
    // it once a complete snapshot becomes available. Do not send it again,
    // thereby retaining the original timestamp and avoiding duplicate pings.
    if (ownership.ok && state.pendingOwnershipEdits.size) {
      for (const [key, pending] of state.pendingOwnershipEdits) {
        try {
          const original = await channel.messages.fetch(pending.messageId);
          const semantic = semanticActionKey(pending.event, pending.action);
          const remembered = semantic ? state.goalMessages.get(semantic) : null;
          const verifiedAssist = semantic ? espnVerifiedAssists.get(semantic)?.action?.assist : null;
          const actionWithAssist = {
            ...pending.action,
            assist: pending.action.ownGoal
              ? null
              : verifiedAssist || remembered?.assist || pending.action.assist || null,
          };
          const corrected = buildPost(pending.event, actionWithAssist, ownership, managerMap, { leagueLabel: league?.leagueName || "187 KICKBASEBANDE" });
          await original.edit({ embeds: [corrected.embed], allowedMentions: { users: [], parse: [] } });
          if (semantic && actionWithAssist.assist) {
            state.goalMessages.set(semantic, {
              ...(remembered || { messageId: pending.messageId }),
              hasAssist: true,
              assist: actionWithAssist.assist,
            });
          }
          state.pendingOwnershipEdits.delete(key);
          console.log(`👤 Bundesliga V5 owner details refreshed: ${pending.action.playerName}`);
        } catch (error) {
          console.warn(`⚠️ Bundesliga V5 owner refresh failed ${key}: ${error?.message || error}`);
        }
      }
    }

    if (!ready.length) return;

    if (!ownership.ok) {
      state.ownershipUnavailableSince ||= Date.now();
      const elapsed = Date.now() - state.ownershipUnavailableSince;
      if (elapsed < OWNER_GRACE_MS) {
        console.warn(`⏳ Bundesliga V5 waiting for Kickbase owners (${elapsed}ms/${OWNER_GRACE_MS}ms): ${ownership.error || ownership.code}`);
        return;
      }
      console.warn(`⚠️ Bundesliga V5 DEGRADED: publishing ${ready.length} ESPN event(s) despite incomplete Kickbase owners: ${ownership.error || ownership.code}`);
    } else {
      state.ownershipUnavailableSince = null;
    }

    const effectiveOwnership = ownership.ok
      ? ownership
      : { ...ownership, ok: true, players: Array.isArray(ownership.players) ? ownership.players : [] };

    ready.sort((a, b) => a.action.sort - b.action.sort);
    for (const { event, action } of ready) {
      const semantic = semanticActionKey(event, action);
      if (state.seen.has(action.key) || (semantic && state.seen.has(semantic))) continue;

      const post = buildPost(event, action, effectiveOwnership, managerMap, { degraded: !ownership.ok, leagueLabel: league?.leagueName || "187 KICKBASEBANDE" });
      const sent = await channel.send({
        embeds: [post.embed],
        allowedMentions: { users: post.mentions, parse: [] },
      }).catch(error => {
        console.error(`❌ Bundesliga V5 post failed: ${error?.message || error}`);
        return null;
      });
      if (!sent) continue;

      console.log(`KBB_TICKER_POST_OK commit=${releaseCommit()} kind=${action.kind} assist=${action.assist ? 1 : 0}`);
      state.seen.add(action.key);
      if (semantic) {
        state.seen.add(semantic);
        state.goalMessages.set(semantic, {
          messageId: sent.id,
          hasAssist: Boolean(action.assist),
          assist: action.assist || null,
        });
      }
      if (!ownership.ok) {
        state.pendingOwnershipEdits.set(action.key, {
          messageId: sent.id,
          event, action,
        });
        // Keep the correction queue bounded during prolonged API outages.
        if (state.pendingOwnershipEdits.size > 100) {
          state.pendingOwnershipEdits.delete(state.pendingOwnershipEdits.keys().next().value);
        }
      }
      state.pendingGoals.delete(action.key);
      state.pendingInjuries.delete(action.key);
      console.log([
        `✅ Bundesliga V5 ${action.kind}: ${action.playerName}`,
        `owner=${post.playerOwner?.managerName || "none"}`,
        action.kind === "goal" ? `assist=${action.assist || "none"}` : null,
        action.kind === "goal" ? `assistOwner=${post.assistOwner?.managerName || "none"}` : null,
      ].filter(Boolean).join(" "));
    }
  } catch (error) {
    const state = states.get(stateKey);
    if (state) state.lastPollError = `${error?.message || error}`;
    console.error(`❌ Bundesliga V5 poll failed for ${guild.id}:`, error?.message || error);
  } finally {
    runningGuilds.delete(stateKey);
  }
}

/**
 * Read-only live diagnosis used by /kbb liveticker-status.
 * The command never posts events and only reports counts/status, so an admin
 * can differentiate ESPN API failures, missing event details, queued actions,
 * and Kickbase ownership restrictions.
 */
export async function diagnoseBundesligaLiveFeed(guildId = null, league = null) {
  const state = guildId ? states.get(feedKey(guildId, league)) : null;
  const report = {
    date: berlinDate(),
    channelId: league?.livetickerChannelId || CHANNEL_ID,
    todayGames: 0,
    eligibleGames: 0,
    liveGames: 0,
    completedGames: 0,
    parsedActions: 0,
    parsedGoals: 0,
    matchSummariesFailed: 0,
    openLigaDbFallbackGoals: state?.lastFallbackGoals ?? null,
    openLigaDbFallbackError: state?.lastFallbackError || null,
    seenEvents: state?.seen.size || 0,
    pendingGoals: state?.pendingGoals.size || 0,
    pendingInjuries: state?.pendingInjuries.size || 0,
    pendingOwnerEdits: state?.pendingOwnershipEdits.size || 0,
    lastPollTime: state?.lastPollTime || null,
    lastPollError: state?.lastPollError || null,
    matches: [],
    errors: [],
  };

  let board;
  try {
    board = await fetchEspnJson(scoreboardUrl());
  } catch (error) {
    report.errors.push(`ESPN scoreboard: ${error?.message || error}`);
    return report;
  }

  const games = Array.isArray(board?.events) ? board.events : [];
  report.todayGames = games.length;
  for (const event of games.slice(0, 15)) {
    const eventId = String(event?.id || "");
    const eligible = isLive(event) || isCompleted(event);
    const match = teams(event);
    const status = event?.status?.type || {};
    const item = {
      id: eventId,
      teams: `${match.home.name} – ${match.away.name}`,
      state: String(status.name || status.state || status.description || "unknown"),
      eligible,
      goalEvents: 0,
      totalEvents: 0,
      summaryOk: null,
    };
    if (isLive(event)) report.liveGames++;
    if (isCompleted(event)) report.completedGames++;
    if (eligible && eventId) {
      report.eligibleGames++;
      let summary;
      try {
        summary = await fetchEspnJson(summaryUrl(eventId));
        item.summaryOk = true;
      } catch (error) {
        report.matchSummariesFailed++;
        item.summaryOk = false;
        report.errors.push(`ESPN match ${eventId}: ${error?.message || error}`);
        summary = {};
      }
      const parsed = actions(summary, event);
      item.totalEvents = parsed.length;
      item.goalEvents = parsed.filter(action => action.kind === "goal").length;
      report.parsedActions += item.totalEvents;
      report.parsedGoals += item.goalEvents;
    }
    report.matches.push(item);
  }
  return report;
}

export function startBundesligaLiveFeedSchedulerV5(client, league = null) {
  const run = async () => {
    for (const guild of client.guilds.cache.values()) await processGuild(guild, league);
  };

  setTimeout(() => run().catch(() => null), 8_000);
  const channelId = league?.livetickerChannelId || CHANNEL_ID;
  console.log(league
    ? `⚽ Bundesliga live feed V5 ready (${league.label}): channel=${channelId}, interval=${POLL_MS}ms, goal-settle=${GOAL_SETTLE_MS}ms, injury-settle=${INJURY_SETTLE_MS}ms`
    : `⚽ Bundesliga live feed V5 ready: channel=${CHANNEL_ID}, interval=${POLL_MS}ms, goal-settle=${GOAL_SETTLE_MS}ms, injury-settle=${INJURY_SETTLE_MS}ms`);
  return setInterval(() => run().catch(() => null), POLL_MS);
}

