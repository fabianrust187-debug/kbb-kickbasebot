const ESPN_SCOREBOARD_BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer/ger.1/scoreboard";
const TIME_ZONE = "Europe/Berlin";
const TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 6 * 60 * 60_000;
const ERROR_CACHE_TTL_MS = 10 * 60_000;

// Verified against the DFB 2026/27 calendar (international break 09–17 Nov)
// and Bundesliga matchday 10 (20–22 Nov). These date-specific guards prevent
// a stale/partial external scoreboard from starting a false Top-5 round.
const VERIFIED_FRIDAY_WINDOWS = new Map([
  ["2026-11-13", { shouldStart: false, fixtureCount: 0, reason: "international-break" }],
  ["2026-11-20", { shouldStart: true, fixtureCount: 9, reason: "official-bundesliga-matchday-10" }],
  // Official DFB/DFL calendars: BL matchdays 12 and 13 are Dec 4–6 and
  // Dec 11–13, 2026. Preserve these windows when ESPN is unavailable.
  ["2026-12-04", { shouldStart: true, fixtureCount: 9, reason: "official-bundesliga-matchday-12" }],
  ["2026-12-11", { shouldStart: true, fixtureCount: 9, reason: "official-bundesliga-matchday-13" }],
  ["2027-01-08", { shouldStart: true, fixtureCount: 9, reason: "official-bundesliga-matchday-15" }],
]);

// League-specific winter reset: matchday 14 is exempt, independently of
// whether Bundesliga fixtures exist. The first new round is matchday 15.
const RESET_START = Date.parse("2026-12-18T20:00:00+01:00");
const RESET_RESUME = Date.parse("2027-01-08T20:00:00+01:00");
export const TOP5_WINTER_RESET_MESSAGE = "Wegen des Winter-Resets ist keine Top-5-Abgabe erforderlich. Nächste Runde: 08.01.2027, 20:00 Uhr; Frist: 12.01.2027, 22:00 Uhr.";

export function isTop5WinterResetPaused(now = new Date()) {
  const time = new Date(now).getTime();
  return time >= RESET_START && time < RESET_RESUME;
}

export function isTop5WinterResetRound(round) {
  return Boolean(round && (round.closeReason === "winter-reset" || isTop5WinterResetPaused(round.createdAt)));
}

export function isTop5WinterResetDeadline(dateKey) {
  return ["2026-12-22", "2026-12-29", "2027-01-05"].includes(dateKey);
}

const cache = new Map();

function berlinParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    weekday: map.weekday,
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour ?? 0),
  };
}

function addDays(parts, days) {
  const value = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
  };
}

function dateKey(parts) {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

// Display hint for the currently verified break. This does not open a round
// or overwrite the active round's actual deadline.
export function getUpcomingVerifiedTop5Schedule(now = new Date()) {
  if (isTop5WinterResetPaused(now)) return {
    reason: "winter-reset",
    nextRoundStart: "08.01.2027, 20:00 Uhr",
    nextSubmissionDeadline: "12.01.2027, 22:00 Uhr",
  };
  const currentKey = dateKey(berlinParts(now));
  const berlinHour = berlinParts(now).hour;
  if (currentKey < "2026-11-09"
    || currentKey > "2026-11-20"
    || (currentKey === "2026-11-20" && berlinHour >= 20)) return null;
  return {
    nextRoundStart: "20.11.2026, 20:00 Uhr",
    nextSubmissionDeadline: "24.11.2026, 22:00 Uhr",
  };
}

function espnDate(parts) {
  return `${String(parts.year).padStart(4, "0")}${String(parts.month).padStart(2, "0")}${String(parts.day).padStart(2, "0")}`;
}

function currentWindowFriday(parts) {
  // Mirror the deadline scheduler's exact Friday 20:00 to Tuesday 22:00 window.
  if (parts.weekday === "Fri" && parts.hour < 20) return null;
  if (parts.weekday === "Tue" && parts.hour >= 22) return null;
  const daysBack = {
    Fri: 0,
    Sat: 1,
    Sun: 2,
    Mon: 3,
    Tue: 4,
  }[parts.weekday];
  if (daysBack === undefined) return null;
  return addDays(parts, -daysBack);
}

function openLigaDbSeason(date) {
  return date.month >= 7 ? date.year : date.year - 1;
}

// Independent free fixture provider. An empty ESPN response must never be
// interpreted as a confirmed international break.
async function fetchOpenLigaDbWindow(friday) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const season = openLigaDbSeason(friday);
    const response = await fetch(`https://api.openligadb.de/getmatchdata/bl1/${season}`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`OpenLigaDB HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error("OpenLigaDB invalid fixtures");
    const fridayKey = dateKey(friday);
    const sundayKey = dateKey(addDays(friday, 2));
    return data.filter(match => {
      // Local German match times are supplied with matchDateTime.
      // UTC fallback is only used when the local field is unavailable.
      let key = String(match?.matchDateTime || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key) && match?.matchDateTimeUTC) {
        key = new Intl.DateTimeFormat("sv-SE", {
          timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
        }).format(new Date(match.matchDateTimeUTC));
      }
      return key >= fridayKey && key <= sundayKey
        && Boolean(match?.team1?.teamName && match?.team2?.teamName);
    }).length;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchScoreboard(parts) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const url = new URL(ESPN_SCOREBOARD_BASE);
    url.searchParams.set("dates", espnDate(parts));
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    return Array.isArray(data?.events) ? data.events : [];
  } finally {
    clearTimeout(timeout);
  }
}

export async function shouldStartScheduledTop5Round(now = new Date()) {
  const parts = berlinParts(now);
  const friday = currentWindowFriday(parts);
  if (!friday) {
    return { ok: true, shouldStart: false, reason: "outside-regular-window" };
  }

  const fridayKey = dateKey(friday);
  if (isTop5WinterResetPaused(now)) return { ok: true, shouldStart: false, fridayKey, fixtureCount: 0, reason: "winter-reset" };
  const verified = VERIFIED_FRIDAY_WINDOWS.get(fridayKey);
  if (verified) {
    return { ok: true, fridayKey, ...verified };
  }

  const cached = cache.get(fridayKey);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  const weekendDates = [friday, addDays(friday, 1), addDays(friday, 2)];
  let successfulRequests = 0;
  let fixtureCount = 0;
  const errors = [];

  for (const day of weekendDates) {
    try {
      const events = await fetchScoreboard(day);
      successfulRequests += 1;
      fixtureCount += events.length;
    } catch (error) {
      errors.push(`${dateKey(day)}: ${error?.message || error}`);
    }
  }

  // ESPN sometimes replies with HTTP 200 but 0 events, or all weekend
  // requests fail. Verify against OpenLigaDB before classifying a weekend.
  let fallbackFixtures = null;
  if (fixtureCount === 0) {
    try {
      fallbackFixtures = await fetchOpenLigaDbWindow(friday);
    } catch (error) {
      errors.push(`OpenLigaDB: ${error?.message || error}`);
    }
  }

  let result;
  let ttl = CACHE_TTL_MS;
  if (fixtureCount > 0 || fallbackFixtures > 0) {
    result = {
      ok: true,
      shouldStart: true,
      fridayKey,
      fixtureCount: fixtureCount || fallbackFixtures,
      reason: fixtureCount ? "bundesliga-matchday" : "bundesliga-matchday-openligadb",
    };
  } else if (successfulRequests === 0 && fallbackFixtures === null) {
    result = {
      ok: false,
      shouldStart: false,
      fridayKey,
      error: `Bundesliga-Spielplan konnte nicht geprüft werden (${errors.join("; ")}).`,
    };
    ttl = ERROR_CACHE_TTL_MS;
  } else if (fallbackFixtures === null) {
    // ESPN alone cannot verify a no-matchday: never silently record an
    // international break based on incomplete information.
    result = {
      ok: false,
      shouldStart: false,
      fridayKey,
      error: `Spieltag nicht sicher überprüfbar: ESPN=0, OpenLigaDB fehlgeschlagen (${errors.join("; ")})`,
    };
    ttl = ERROR_CACHE_TTL_MS;
  } else {
    result = {
      ok: true,
      shouldStart: false,
      fridayKey,
      fixtureCount: 0,
      reason: "no-bundesliga-fixtures-confirmed",
    };
  }

  cache.set(fridayKey, { result, expiresAt: Date.now() + ttl });
  return result;
}

