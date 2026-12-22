import { ACTIVE_MANAGER_TARGET } from "./activeManagerRoster.js";

const API_BASE = "https://api.kickbase.com/v4";
const DEFAULT_LEAGUE_NAME = process.env.KICKBASE_LEAGUE_NAME || "187 KICKBASEBANDE";
const REQUEST_TIMEOUT_MS = Math.max(3000, Number(process.env.KICKBASE_API_TIMEOUT_MS || 10000));
// A full league snapshot needs multiple authenticated requests; cache healthy results long enough to avoid rate limits.
const CACHE_MS = Math.max(180000, Number(process.env.KBB_OWNERSHIP_CACHE_MS || 300000));

let cachedToken = String(process.env.KICKBASE_TOKEN || "").trim() || null;
// League IDs, snapshots and in-flight snapshot builds are kept per league
// context (see leagueContext.js) so Liga 1 and Liga 2 never share owner
// data. The Kickbase account token stays shared: both leagues belong to the
// same account. Without a context everything resolves Liga 1 as before.
const leagueIdCache = new Map();
const configuredLeague1Id = String(process.env.KICKBASE_LEAGUE_ID || "").trim() || null;
if (configuredLeague1Id) leagueIdCache.set("liga1", configuredLeague1Id);
const snapshotCaches = new Map();
const pendingSnapshots = new Map();
let pendingLogin = null;

function leagueKeyOf(league) {
  return league?.key || "liga1";
}

function leagueNameOf(league) {
  return league?.leagueName || DEFAULT_LEAGUE_NAME;
}

export function normalizeKickbasePlayerName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function numberOrNull(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { Accept: "application/json", ...(options.headers || {}) },
    });
    let data = null;
    try { data = await response.json(); } catch {}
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
    if (!response.ok || !data?.tkn) throw new Error(`Kickbase login failed (${response.status}).`);
    cachedToken = String(data.tkn);
    return cachedToken;
  })();
  try {
    return await pendingLogin;
  } finally {
    pendingLogin = null;
  }
}

async function getToken(force = false) {
  if (!force && cachedToken) return cachedToken;
  if (process.env.KICKBASE_EMAIL && process.env.KICKBASE_PASSWORD) return login();
  cachedToken = String(process.env.KICKBASE_TOKEN || "").trim() || null;
  return cachedToken;
}

async function apiGet(path) {
  let token = await getToken();
  if (!token) throw new Error("Kickbase API credentials are not configured.");

  const request = authToken => fetchJson(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${authToken}` },
  });

  let result = await request(token);
  if (result.response.status === 401 && process.env.KICKBASE_EMAIL && process.env.KICKBASE_PASSWORD) {
    cachedToken = null;
    token = await getToken(true);
    result = await request(token);
  }
  if (!result.response.ok) throw new Error(`Kickbase API request failed (${result.response.status}) for ${path}.`);
  return result.data;
}

async function resolveLeagueId(league = null) {
  const key = leagueKeyOf(league);
  if (leagueIdCache.has(key)) return leagueIdCache.get(key);

  const configured = String(league?.leagueId || (key === "liga1" ? process.env.KICKBASE_LEAGUE_ID || "" : "")).trim();
  if (configured) {
    leagueIdCache.set(key, configured);
    return configured;
  }

  for (const path of ["/leagues", "/leagues/selection"]) {
    try {
      const data = await apiGet(path);
      const leagues = Array.isArray(data?.it) ? data.it : Array.isArray(data) ? data : [];
      const wanted = normalizeKickbasePlayerName(leagueNameOf(league));
      const match = leagues.find(item => normalizeKickbasePlayerName(item?.n ?? item?.name) === wanted);
      if (match) {
        const resolved = String(match.i ?? match.id ?? "").trim() || null;
        if (resolved) {
          leagueIdCache.set(key, resolved);
          return resolved;
        }
      }
    } catch (error) {
      console.warn(`⚠️ Kickbase league discovery failed ${path}: ${error?.message || error}`);
    }
  }
  return null;
}

function managerEntries(data) {
  if (!data || typeof data !== "object") return [];
  const arrays = [data.us, data.u, data.managers, data.users, data.it, data.m, data.results, data.items,
    data.data?.us, data.data?.users, data.data?.managers, data.data?.it];
  return arrays.find(Array.isArray) || (Array.isArray(data) ? data : []);
}

function parseManagers(data) {
  const map = new Map();
  for (const entry of managerEntries(data)) {
    if (!entry || typeof entry !== "object") continue;
    const nested = entry.u && typeof entry.u === "object" ? entry.u : null;
    const managerId = String(
      entry.i ?? entry.id ?? entry.ui ?? entry.uid ?? entry.userId ?? entry.managerId
      ?? nested?.i ?? nested?.id ?? "",
    ).trim();
    const managerName = String(
      entry.n ?? entry.name ?? entry.unm ?? entry.username ?? entry.managerName
      ?? nested?.n ?? nested?.name ?? nested?.unm ?? "",
    ).trim();
    if (!managerId) continue;
    map.set(managerId, { managerId, managerName: managerName || "Unbekannter Manager" });
  }
  return [...map.values()];
}

function mergeManagers(...lists) {
  const map = new Map();
  for (const list of lists) {
    for (const manager of list || []) {
      if (!manager?.managerId) continue;
      const existing = map.get(manager.managerId);
      if (!existing || existing.managerName === "Unbekannter Manager") map.set(manager.managerId, manager);
    }
  }
  return [...map.values()];
}

function playerName(player) {
  const first = String(player?.fn ?? player?.firstName ?? "").trim();
  const last = String(player?.ln ?? player?.lastName ?? "").trim();
  const n = String(player?.n ?? player?.name ?? player?.displayName ?? player?.fullName ?? "").trim();
  if (first && last) return `${first} ${last}`;
  if (first && n && !normalizeKickbasePlayerName(n).startsWith(normalizeKickbasePlayerName(first))) return `${first} ${n}`;
  return n || first;
}

function looksLikePlayer(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const id = value.i ?? value.id ?? value.pi ?? value.playerId;
  const hasName = value.fn !== undefined || value.ln !== undefined || value.n !== undefined
    || value.name !== undefined || value.displayName !== undefined;
  const playerSignals = value.tid !== undefined || value.teamId !== undefined || value.mv !== undefined
    || value.st !== undefined || value.pos !== undefined || value.p !== undefined || value.t !== undefined;
  return Boolean(id && hasName && playerSignals);
}

function extractPlayerList(data) {
  const found = new Map();

  const visit = (value, depth = 0) => {
    if (!value || depth > 6) return;

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    if (typeof value !== "object") return;

    if (looksLikePlayer(value)) {
      const id = String(value?.i ?? value?.id ?? value?.pi ?? value?.playerId ?? "").trim();
      const name = playerName(value);
      const key = id ? `id:${id}` : (name ? `name:${normalizeKickbasePlayerName(name)}` : null);
      if (key) {
        const existing = found.get(key) || {};
        found.set(key, { ...existing, ...value });
      }
    }

    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object") visit(nested, depth + 1);
    }
  };

  visit(data);
  return [...found.values()];
}

function parsePlayers(data, manager, { live = false } = {}) {
  return extractPlayerList(data).map(player => {
    const id = String(player?.i ?? player?.id ?? player?.pi ?? player?.playerId ?? "").trim() || null;
    const name = playerName(player) || id;
    if (!name) return null;
    return {
      playerId: id,
      playerName: name,
      normalizedName: normalizeKickbasePlayerName(name),
      teamId: String(player?.tid ?? player?.teamId ?? "").trim() || null,
      livePoints: numberOrNull(player?.t ?? player?.p ?? player?.points ?? player?.livePoints),
      managerId: manager.managerId,
      managerName: manager.managerName,
      live,
    };
  }).filter(Boolean);
}

function parseLive(data) {
  const users = Array.isArray(data?.u) ? data.u : Array.isArray(data?.us) ? data.us : [];
  const managers = [];
  const players = [];
  for (const user of users) {
    const manager = {
      managerId: String(user?.id ?? user?.i ?? user?.ui ?? user?.u?.i ?? "").trim() || null,
      managerName: String(user?.n ?? user?.name ?? user?.unm ?? user?.u?.n ?? "").trim() || "Unbekannter Manager",
    };
    if (!manager.managerId) continue;
    managers.push(manager);
    players.push(...parsePlayers(user, manager, { live: true }));
  }
  return { managers, players };
}

function mergePlayers(squadPlayers, livePlayers) {
  const map = new Map();
  const keyOf = player => player.playerId ? `id:${player.playerId}` : `name:${normalizeKickbasePlayerName(player.playerName)}`;
  for (const player of squadPlayers) map.set(keyOf(player), player);
  for (const player of livePlayers) {
    const key = keyOf(player);
    map.set(key, { ...(map.get(key) || {}), ...player, live: true });
  }
  return [...map.values()];
}

async function loadManagerDirectory(leagueId, liveManagers) {
  const sources = [liveManagers];
  for (const path of [
    `/leagues/${leagueId}/overview?includeManagersAndBattles=true`,
    `/leagues/${leagueId}/ranking`,
    `/leagues/${leagueId}/managers`,
    `/leagues/${leagueId}/users`,
    `/leagues/${leagueId}/settings/managers`,
  ]) {
    try {
      const parsed = parseManagers(await apiGet(path));
      console.log(`👤 Kickbase manager source ${path}: ${parsed.length} manager(s)`);
      sources.push(parsed);
    } catch (error) {
      console.warn(`⚠️ Kickbase manager source failed ${path}: ${error?.message || error}`);
    }
  }
  return mergeManagers(...sources);
}

async function loadManagerSquad(leagueId, manager) {
  // Prefer the two documented read-only sources. The earlier implementation
  // requested five URLs per manager on EVERY goal, often hitting API 429.
  const primaryPaths = [
    `/leagues/${leagueId}/managers/${manager.managerId}/squad`,
    `/leagues/${leagueId}/users/${manager.managerId}/teamcenter`,
  ];
  const fallbackPaths = [
    `/leagues/${leagueId}/managers/${manager.managerId}/players`,
    `/leagues/${leagueId}/users/${manager.managerId}/squad`,
    `/leagues/${leagueId}/users/${manager.managerId}/players`,
  ];
  const combined = new Map();
  const keyOf = player => player.playerId
    ? `id:${player.playerId}`
    : `name:${normalizeKickbasePlayerName(player.playerName)}`;

  const collect = async path => {
    try {
      const players = parsePlayers(await apiGet(path), manager);
      for (const player of players) {
        const key = keyOf(player);
        combined.set(key, { ...(combined.get(key) || {}), ...player });
      }
      return players.length;
    } catch (error) {
      console.warn(`⚠️ Kickbase squad ${manager.managerName} ${path}: ${error?.message || error}`);
      return 0;
    }
  };
  for (const path of primaryPaths) await collect(path);
  // Only probe less reliable variants if both documented sources were empty.
  if (!combined.size) {
    for (const path of fallbackPaths) {
      if (await collect(path)) break;
    }
  }
  console.log(`👥 Kickbase roster ${manager.managerName}: ${combined.size} player(s)`);
  return [...combined.values()];
}

// Keep request concurrency low: rate-limiting here previously caused the
// whole liveticker to lose every manager tag.
async function loadLeagueSquads(leagueId, managers, concurrency = 4) {
  const results = new Array(managers.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, managers.length) }, async () => {
    while (next < managers.length) {
      const index = next++;
      results[index] = await loadManagerSquad(leagueId, managers[index]);
    }
  });
  await Promise.all(workers);
  return results.flat();
}

function sameManager(matches) {
  if (!matches.length) return null;
  const managerIds = new Set(matches.map(player => String(player.managerId || "")).filter(Boolean));
  if (managerIds.size !== 1) return null;

  const preferred = matches.find(player => player.live) || matches.find(player => player.playerId) || matches[0];
  return preferred || null;
}

export function findOwnerInOwnershipSnapshot(playerNameToFind, snapshot) {
  if (!snapshot?.ok || !Array.isArray(snapshot.players)) return null;
  const wanted = normalizeKickbasePlayerName(playerNameToFind);
  if (!wanted) return null;

  const exact = snapshot.players.filter(player => normalizeKickbasePlayerName(player.playerName) === wanted);
  if (exact.length) return sameManager(exact);

  const wantedParts = wanted.split(" ").filter(Boolean);
  const surname = wantedParts.at(-1);
  if (!surname) return null;

  const surnameMatches = snapshot.players.filter(player => {
    const parts = normalizeKickbasePlayerName(player.playerName).split(" ").filter(Boolean);
    return parts.at(-1) === surname;
  });
  if (surnameMatches.length) return sameManager(surnameMatches);

  const contained = snapshot.players.filter(player => {
    const key = normalizeKickbasePlayerName(player.playerName);
    if (!key) return false;
    return key.includes(wanted) || wanted.includes(key);
  });
  return sameManager(contained);
}

export function findSimilarOwnershipPlayers(playerNameToFind, snapshot, limit = 8) {
  if (!snapshot?.ok || !Array.isArray(snapshot.players)) return [];
  const wanted = normalizeKickbasePlayerName(playerNameToFind);
  if (!wanted) return [];
  const tokens = wanted.split(" ").filter(Boolean);
  return snapshot.players
    .map(player => {
      const key = normalizeKickbasePlayerName(player.playerName);
      let score = key === wanted ? 100 : 0;
      for (const token of tokens) if (key.includes(token)) score += 10;
      if (key.includes(wanted) || wanted.includes(key)) score += 20;
      return { player, score };
    })
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.player);
}

// A successful HTTP response is not necessarily a usable owner index.
// Do not publish dozens of ownerless live events during a Kickbase outage.
// Liga 1 keeps its historical absolute check: the league has 13 active
// managers since Raps left, and a stale hosting variable of 14 must never
// make this index appear incomplete. Liga 2 has no pinned target yet, so
// completeness there is judged relative to the managers actually found in
// that league (KICKBASE_LEAGUE2_MANAGER_TARGET can pin an absolute value).
function ownershipSnapshotComplete({ managers, loadedManagers, players }, league) {
  const target = league?.expectedManagers;
  if (Number.isFinite(target) && target > 0) {
    return managers.length >= Math.ceil(target * 0.85)
      && loadedManagers.size >= Math.ceil(target * 0.85)
      && players.length >= Math.max(20, loadedManagers.size * 7);
  }
  if (league && league.key !== "liga1") {
    return managers.length >= 3
      && loadedManagers.size >= Math.ceil(managers.length * 0.85)
      && players.length >= Math.max(20, loadedManagers.size * 7);
  }
  const expectedManagers = ACTIVE_MANAGER_TARGET;
  return managers.length >= Math.ceil(expectedManagers * 0.85)
    && loadedManagers.size >= Math.ceil(expectedManagers * 0.85)
    && players.length >= Math.max(20, loadedManagers.size * 7);
}

export async function getReliableKickbaseOwnership({ force = false, league = null } = {}) {
  const key = leagueKeyOf(league);
  const cache = snapshotCaches.get(key) || { expiresAt: 0, value: null };
  if (!force && cache.value?.ok && cache.expiresAt > Date.now()) return cache.value;
  if (pendingSnapshots.has(key)) return pendingSnapshots.get(key);

  const pending = (async () => {
    try {
      const leagueId = await resolveLeagueId(league);
      if (!leagueId) return { ok: false, code: "LEAGUE_NOT_FOUND", error: "Kickbase-Liga konnte nicht gefunden werden." };

      let live = { managers: [], players: [] };
      try {
        live = parseLive(await apiGet(`/leagues/${leagueId}/live`));
      } catch (error) {
        console.warn(`⚠️ Kickbase live ownership unavailable: ${error?.message || error}`);
      }

      const managers = await loadManagerDirectory(leagueId, live.managers);
      const squadPlayers = await loadLeagueSquads(leagueId, managers);
      const players = mergePlayers(squadPlayers, live.players);
      const stats = {
        leagueId,
        leagueName: leagueNameOf(league),
        leagueKey: key,
        managers,
        players,
        livePlayerCount: live.players.length,
        squadPlayerCount: squadPlayers.length,
        managersWithRoster: new Set(squadPlayers.map(player => player.managerId).filter(Boolean)).size,
        fetchedAt: new Date().toISOString(),
      };

      const loadedManagers = new Set(squadPlayers.map(player => player.managerId).filter(Boolean));
      const valid = ownershipSnapshotComplete({ managers, loadedManagers, players }, league);
      const value = valid
        ? { ok: true, ...stats }
        : {
            ok: false,
            code: "INCOMPLETE_OWNERSHIP",
            error: `Besitzerindex unvollständig: ${managers.length} Manager, ${stats.managersWithRoster} Manager mit Kader, ${squadPlayers.length} Kaderspieler, ${live.players.length} Live-Spieler.`,
            ...stats,
          };
      console.log(`👤 Kickbase owner health (${key}): ${value.ok ? "OK" : "INCOMPLETE"}, managers=${managers.length}, squads=${squadPlayers.length}, live=${live.players.length}, merged=${players.length}`);
      if (value.ok) snapshotCaches.set(key, { value, expiresAt: Date.now() + CACHE_MS });
      return value;
    } catch (error) {
      return { ok: false, code: "API_ERROR", error: error?.message || "Kickbase-Besitzerdaten konnten nicht geladen werden." };
    }
  })();
  pendingSnapshots.set(key, pending);

  try {
    return await pending;
  } finally {
    if (pendingSnapshots.get(key) === pending) pendingSnapshots.delete(key);
  }
}
