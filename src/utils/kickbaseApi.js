const API_BASE = "https://api.kickbase.com/v4";
const DEFAULT_COMPETITION_ID = process.env.KICKBASE_COMPETITION_ID || "1";
const DEFAULT_LEAGUE_NAME = process.env.KICKBASE_LEAGUE_NAME || "187 KICKBASEBANDE";
const REQUEST_TIMEOUT_MS = Math.max(3000, Number(process.env.KICKBASE_API_TIMEOUT_MS || 10000));
const RATE_LIMIT_RETRIES = 2;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let cachedToken = String(process.env.KICKBASE_TOKEN || "").trim() || null;
// League IDs are cached per league context (see leagueContext.js). All
// current callers use the default Liga-1 resolution; the per-key cache only
// prepares the same separation the feeds already use.
const leagueIdCache = new Map();
const configuredLeague1Id = String(process.env.KICKBASE_LEAGUE_ID || "").trim() || null;
if (configuredLeague1Id) leagueIdCache.set("liga1", configuredLeague1Id);
let pendingLogin = null;

function normalize(value) {
  return String(value || "")
    // NFD does not decompose characters such as Norwegian ø.
    .replace(/[øØ]/g, "o")
    .replace(/[æÆ]/g, "ae")
    .replace(/[œŒ]/g, "oe")
    .replace(/[łŁ]/g, "l")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const clean = value.replace(/[^0-9.-]/g, "");
    const parsed = Number(clean);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractArray(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];

  for (const key of ["it", "players", "pl", "leagues", "l", "items", "results"]) {
    if (Array.isArray(data[key])) return data[key];
  }

  const firstArray = Object.values(data).find(Array.isArray);
  return firstArray || [];
}

function extractMarketValue(data) {
  if (data === null || data === undefined) return null;

  if (Array.isArray(data)) {
    for (let index = data.length - 1; index >= 0; index -= 1) {
      const value = extractMarketValue(data[index]);
      if (value !== null) return value;
    }
    return null;
  }

  if (typeof data !== "object") return null;

  for (const key of ["mv", "marketValue", "marketvalue", "value"]) {
    const value = asNumber(data[key]);
    if (value !== null && value >= 0) return value;
  }

  // Player detail payloads can be nested under a player wrapper rather
  // than exposing "mv" directly at the root.
  for (const key of ["player", "pl", "p", "detail", "data"]) {
    const nested = data[key];
    if (!nested || typeof nested !== "object") continue;
    const value = extractMarketValue(nested);
    if (value !== null) return value;
  }

  if (Array.isArray(data.it)) {
    const value = extractMarketValue(data.it);
    if (value !== null) return value;
  }

  return null;
}

function toPlayer(record) {
  if (!record || typeof record !== "object") return null;

  // Search responses use `pi`, while detail responses use `i`.
  const id = String(record.pi ?? record.i ?? record.id ?? record.pid ?? record.playerId ?? "").trim();
  if (!id) return null;

  const firstName = String(record.fn ?? record.firstName ?? record.firstname ?? "").trim();
  const lastName = String(record.ln ?? record.lastName ?? record.lastname ?? "").trim();
  const explicitName = String(record.n ?? record.name ?? "").trim();
  const combined = [firstName, lastName].filter(Boolean).join(" ").trim();
  const name = combined || explicitName || id;

  return {
    id,
    name,
    firstName,
    lastName,
    marketValue: extractMarketValue(record),
    raw: record,
  };
}

function playerScore(player, query) {
  const q = normalize(query);
  const full = normalize(player.name);
  const first = normalize(player.firstName);
  const last = normalize(player.lastName);

  if (!q || !full) return 0;
  if (full === q) return 100;
  const compact = value => value.replace(/ /g, "");
  if (compact(full) === compact(q)) return 99;
  if (last && compact(last) === compact(q)) return 95;
  if (last === q) return 96;
  if (first === q) return 90;
  if (q.length >= 3 && (" " + full + " ").includes(" " + q + " ")) return 86;
  if (q.length >= 5 && (full.startsWith(q) || full.endsWith(q))) return 78;

  return 0;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    return { response, data };
  } finally {
    clearTimeout(timeout);
  }
}

async function login() {
  if (pendingLogin) return pendingLogin;
  pendingLogin = (async () => {
    const email = String(process.env.KICKBASE_EMAIL || "").trim();
    const password = String(process.env.KICKBASE_PASSWORD || "");
    if (!email || !password) return null;

    const { response, data } = await fetchJson(`${API_BASE}/user/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ em: email, loy: false, pass: password, rep: {} }),
    });
    if (!response.ok || !data?.tkn) {
      throw new Error(`Kickbase login failed (${response.status}).`);
    }
    cachedToken = String(data.tkn);
    return cachedToken;
  })();
  try { return await pendingLogin; }
  finally { pendingLogin = null; }
}

async function getToken(forceLogin = false) {
  if (!forceLogin && cachedToken) return cachedToken;

  const email = String(process.env.KICKBASE_EMAIL || "").trim();
  const password = String(process.env.KICKBASE_PASSWORD || "");
  if (email && password) return login();

  if (!forceLogin) {
    cachedToken = String(process.env.KICKBASE_TOKEN || "").trim() || null;
    return cachedToken;
  }

  return null;
}

// Retry only temporary errors, with a short bounded pause. Permanent 4xx
// errors (including invalid credentials) are passed back immediately.
async function apiGet(path, query = null) {
  const url = new URL(`${API_BASE}${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
  }

  for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt++) {
    let token = await getToken();
    if (!token) {
      const error = new Error("Kickbase API credentials are not configured.");
      error.code = "NOT_CONFIGURED";
      throw error;
    }

    try {
      const request = authToken => fetchJson(url.toString(), {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      let result = await request(token);
      if (result.response.status === 401
        && process.env.KICKBASE_EMAIL && process.env.KICKBASE_PASSWORD) {
        // If another request already refreshed the token, use that token
        // rather than forcing a second login.
        if (cachedToken && cachedToken !== token) token = cachedToken;
        else {
          cachedToken = null;
          token = await getToken(true);
        }
        if (token) result = await request(token);
      }

      if (result.response.ok) return result.data;
      const status = result.response.status;
      if (RETRY_STATUSES.has(status) && attempt < RATE_LIMIT_RETRIES) {
        const retryHeader = Number(result.response.headers.get("retry-after"));
        const backoff = Number.isFinite(retryHeader) && retryHeader > 0
          ? Math.min(5000, retryHeader * 1000)
          : Math.min(4000, 750 * (2 ** attempt));
        console.warn(`⚠️ Kickbase ${path}: HTTP ${status}, retry ${attempt + 1}/${RATE_LIMIT_RETRIES} in ${backoff}ms`);
        await sleep(backoff);
        continue;
      }
      const error = new Error(`Kickbase API HTTP ${status} for ${path}.`);
      error.status = status;
      error.code = status === 401 ? "AUTH_FAILED"
        : status === 429 ? "RATE_LIMIT"
        : "API_ERROR";
      throw error;
    } catch (error) {
      const transientNetworkError = error?.name === "AbortError"
        || error?.name === "TypeError";
      if (transientNetworkError && attempt < RATE_LIMIT_RETRIES) {
        const pause = Math.min(4000, 750 * (2 ** attempt));
        console.warn(`⚠️ Kickbase ${path}: ${error.name}, retry ${attempt + 1}/${RATE_LIMIT_RETRIES}`);
        await sleep(pause);
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Kickbase API request failed after retries for ${path}.`);
}

async function resolveLeagueId(league = null) {
  const key = league?.key || "liga1";
  if (leagueIdCache.has(key)) return leagueIdCache.get(key);

  const configured = String(league?.leagueId || (key === "liga1" ? process.env.KICKBASE_LEAGUE_ID || "" : "")).trim();
  if (configured) {
    leagueIdCache.set(key, configured);
    return configured;
  }

  const data = await apiGet("/leagues");
  const leagues = extractArray(data);
  const wanted = normalize(league?.leagueName || DEFAULT_LEAGUE_NAME);

  const match = leagues.find(entry => normalize(entry?.n ?? entry?.name) === wanted);
  if (match) {
    const resolved = String(match.i ?? match.id ?? "").trim() || null;
    if (resolved) leagueIdCache.set(key, resolved);
    return resolved;
  }

  return null;
}

async function searchPlayers(query) {
  const leagueId = await resolveLeagueId();
  if (!leagueId) {
    const error = new Error(`Kickbase-Liga \"${DEFAULT_LEAGUE_NAME}\" konnte nicht aufgelöst werden.`);
    error.code = "LEAGUE_NOT_FOUND";
    throw error;
  }

  const data = await apiGet(`/competitions/${DEFAULT_COMPETITION_ID}/players/search`, {
    leagueId,
    query,
    start: 0,
    max: 20,
  });

  return extractArray(data).map(toPlayer).filter(Boolean);
}

// Kickbase may index the same name using different national spellings.
// Query alternatives only where they differ from the entered spelling and
 // keep every candidate, so a similar name never silently wins.
function playerSearchQueries(input) {
  const original = String(input || "").trim();
  const nordic = original.replace(/ö/gi, "ø");
  const german = original.replace(/ø/gi, "ö");
  const ascii = normalize(original);
  const digraph = original
    .replace(/[äæ]/gi, "ae")
    .replace(/[öø]/gi, "oe")
    .replace(/ü/gi, "ue")
    .replace(/ß/g, "ss");

  const seen = new Set();
  return [original, nordic, german, ascii, digraph].filter(value => {
    const key = value.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Known user-reported spelling; always verify the canonical name in API results.
const VERIFIED_NAME_ALIASES = new Map([
  ["el oahdi", "el ouahdi"],
  ["eloahdi", "el ouahdi"],
  ["oahdi", "ouahdi"],
  ["zakaria el oahdi", "zakaria el ouahdi"],
]);

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function fuzzyScore(player, query) {
  const q = normalize(query).replace(/ /g, "");
  if (q.length < 4 || q.length > 80) return 0;
  const names = [player.name, player.lastName, player.firstName, ...normalize(player.name).split(" ")];
  const distance = Math.min(...names.map(name => normalize(name).replace(/ /g, ""))
    .filter(name => name.length >= 4).map(name => editDistance(q, name)));
  const max = q.length >= 8 ? 2 : 1;
  return distance <= max ? 70 - distance : 0;
}

function fallbackQueries(query) {
  const normalized = normalize(query);
  const tokens = normalized.split(" ").filter(token => token.length >= 3)
    .sort((a, b) => b.length - a.length);
  const fragments = [];
  for (const token of tokens.slice(0, 3)) {
    fragments.push(token);
    if (token.length >= 5) fragments.push(token.slice(0, 3), token.slice(-3));
    if (token.length >= 6) fragments.push(token.slice(1, 4));
  }
  return [...new Set(fragments)].slice(0, 8);
}

async function searchPlayersWithSpellingVariants(query) {
  const playersById = new Map();
  const searched = new Set();
  const alias = VERIFIED_NAME_ALIASES.get(normalize(query));
  async function collect(spelling) {
    const key = spelling.toLowerCase();
    if (searched.has(key)) return;
    searched.add(key);
    for (const player of await searchPlayers(spelling)) {
      if (!playersById.has(player.id)) playersById.set(player.id, player);
    }
  }
  for (const spelling of playerSearchQueries(query)) await collect(spelling);
  if (alias) {
    await collect(alias);
    // Some upstream indexes only accept the distinctive surname token.
    if (![...playersById.values()].some(player => playerScore(player, alias) >= 86)) {
      await collect(alias.split(" ").at(-1));
    }
  }
  if (![...playersById.values()].some(player =>
    playerScore(player, query) >= 86 || (alias && playerScore(player, alias) >= 86))) {
    for (const spelling of fallbackQueries(query)) await collect(spelling);
  }
  return [...playersById.values()];
}

function choosePlayer(players, query) {
  const alias = VERIFIED_NAME_ALIASES.get(normalize(query));
  const ranked = players.map(player => {
    const direct = playerScore(player, query);
    const canonical = alias ? playerScore(player, alias) : 0;
    return { player, score: Math.max(direct, canonical >= 86 ? canonical : 0, fuzzyScore(player, query)) };
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) return { player: null, ambiguous: false, suggestions: [] };
  const best = ranked[0], second = ranked[1];
  const suggestions = ranked.slice(0, 5).map(entry => entry.player.name);
  // Only a strong name match (or verified alias) can be automatically saved.
  // Typo/substring candidates require a fresh exact input, even when unique.
  // Equal full names with different IDs must also never be guessed.
  if (best.score < 86 || (second && second.score >= best.score - 5)) {
    return { player: null, ambiguous: true, suggestions };
  }
  return { player: best.player, ambiguous: false };
}

async function loadCurrentMarketValue(player) {
  // Player search usually includes the current market value. Avoid the old
  // unconditional competition + league detail double-call for every submit.
  let marketValue = player.marketValue;
  let detail = null;
  let leagueId = null;

  try {
    leagueId = await resolveLeagueId();
  } catch (error) {
    console.warn(`⚠️ Kickbase league lookup for MW failed: ${error?.code || error?.message || error}`);
  }

  // League detail is preferred where present, but do not discard the search
  // value if that optional endpoint is unavailable.
  if (leagueId) {
    try {
      const leaguePlayer = await apiGet(`/leagues/${leagueId}/players/${player.id}`);
      marketValue = extractMarketValue(leaguePlayer) ?? marketValue;
      detail = leaguePlayer;
    } catch (error) {
      console.warn(`⚠️ Kickbase league player detail unavailable for ${player.id}: ${error?.code || error?.message || error}`);
    }
  }

  if (marketValue === null) {
    try {
      const competitionPlayer = await apiGet(`/competitions/${DEFAULT_COMPETITION_ID}/players/${player.id}`);
      marketValue = extractMarketValue(competitionPlayer) ?? marketValue;
      detail = detail || competitionPlayer;
    } catch (error) {
      console.warn(`⚠️ Kickbase competition player detail unavailable for ${player.id}: ${error?.code || error?.message || error}`);
    }
  }

  if (marketValue === null && leagueId) {
    try {
      const history = await apiGet(`/leagues/${leagueId}/players/${player.id}/marketValue/365`);
      marketValue = extractMarketValue(history);
    } catch (error) {
      console.warn(`⚠️ Kickbase historical market value unavailable for ${player.id}: ${error?.code || error?.message || error}`);
    }
  }

  const detailPlayer = toPlayer(detail);
  return {
    marketValue,
    leagueId,
    officialName: detailPlayer?.name && detailPlayer.name !== player.id ? detailPlayer.name : player.name,
  };
}

export function isKickbaseApiConfigured() {
  return Boolean(
    String(process.env.KICKBASE_TOKEN || "").trim()
    || (String(process.env.KICKBASE_EMAIL || "").trim() && String(process.env.KICKBASE_PASSWORD || "")),
  );
}

export function formatMarketValue(value) {
  const number = asNumber(value);
  if (number === null) return "nicht verfügbar";
  return `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(Math.round(number))} €`;
}

export async function resolveKickbasePlayerMarketValue(inputName) {
  const submittedName = String(inputName || "").trim().replace(/\s+/g, " ");
  if (!submittedName) return { ok: false, code: "INVALID_NAME", error: "Kein Spielername angegeben." };

  if (!isKickbaseApiConfigured()) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "Kickbase API ist noch nicht konfiguriert.",
      submittedName,
    };
  }

  try {
    const players = await searchPlayersWithSpellingVariants(submittedName);
    const selected = choosePlayer(players, submittedName);

    if (selected.ambiguous) {
      return {
        ok: false,
        code: "AMBIGUOUS",
        error: "Bitte bestätige den gewünschten Spieler durch erneute Eingabe seines vollständigen Namens.",
        suggestions: selected.suggestions || [],
        submittedName,
      };
    }

    if (!selected.player) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error: "Spieler wurde bei Kickbase nicht gefunden.",
        suggestions: selected.suggestions || [],
        submittedName,
      };
    }

    const current = await loadCurrentMarketValue(selected.player);
    if (!Number.isFinite(current.marketValue) || current.marketValue < 0) {
      return {
        ok: false,
        code: "VALUE_MISSING",
        error: "Spieler gefunden, aber Kickbase hat aktuell keinen gültigen Marktwert geliefert.",
        submittedName,
        playerName: current.officialName || selected.player.name,
      };
    }
    return {
      ok: true,
      submittedName,
      playerId: selected.player.id,
      playerName: current.officialName || selected.player.name,
      marketValue: current.marketValue,
      fetchedAt: new Date().toISOString(),
      source: "kickbase-v4-unofficial",
      competitionId: DEFAULT_COMPETITION_ID,
      leagueId: current.leagueId,
    };
  } catch (error) {
    return {
      ok: false,
      code: error?.code || "API_ERROR",
      error: error?.message || "Kickbase API konnte nicht abgefragt werden.",
      submittedName,
    };
  }
}
