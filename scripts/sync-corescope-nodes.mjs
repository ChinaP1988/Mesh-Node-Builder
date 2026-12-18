import fs from "node:fs/promises";
import path from "node:path";

const CORESCOPE_SOURCE_PAGE_URL = "https://chicagolandmesh.org/corescope/nodes/";
const CORESCOPE_UPSTREAM_ENDPOINT = "https://corescope.chicagolandmesh.org/api/nodes";
const CORESCOPE_STATUS_THRESHOLD_NOTE =
  "Active status matches CoreScope rules: repeaters and rooms heard within 72h; companions and other roles heard within 24h (using newest of last_heard and last_seen).";

const PAGE_SIZE = 500;
const SAFETY_CAP = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
const INFRA_SILENT_MS = 72 * 60 * 60 * 1000;
const NODE_SILENT_MS = 24 * 60 * 60 * 1000;

const toStr = (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);
const toIso = (v) => {
  const s = toStr(v);
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};
const toNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const toInt = (v) => {
  const n = toNum(v);
  return n === null ? null : Math.trunc(n);
};
const toBool = (v) => (typeof v === "boolean" ? v : null);

function normalizeRole(value) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "repeater" || raw === "companion" || raw === "room" || raw === "sensor") {
    return raw;
  }
  return "unknown";
}

function computeEffectiveLastHeard(lastHeard, lastSeen) {
  const heardMs = lastHeard ? Date.parse(lastHeard) : Number.NaN;
  const seenMs = lastSeen ? Date.parse(lastSeen) : Number.NaN;
  if (!Number.isNaN(heardMs) && !Number.isNaN(seenMs)) {
    return new Date(Math.max(heardMs, seenMs)).toISOString();
  }
  if (!Number.isNaN(heardMs)) return new Date(heardMs).toISOString();
  if (!Number.isNaN(seenMs)) return new Date(seenMs).toISOString();
  return null;
}

function computeNodeStatus(role, effectiveLastHeard, nowMs) {
  if (!effectiveLastHeard) return "stale";
  const heardMs = Date.parse(effectiveLastHeard);
  if (Number.isNaN(heardMs)) return "stale";
  const thresholdMs = role === "repeater" || role === "room" ? INFRA_SILENT_MS : NODE_SILENT_MS;
  return nowMs - heardMs < thresholdMs ? "active" : "stale";
}

function normalizeNode(raw, nowMs) {
  const publicKey = toStr(raw?.public_key);
  if (!publicKey) return null;

  const role = normalizeRole(raw.role);
  const lastHeard = toIso(raw.last_heard);
  const lastSeen = toIso(raw.last_seen);
  const effectiveLastHeard = computeEffectiveLastHeard(lastHeard, lastSeen);
  const status = computeNodeStatus(role, effectiveLastHeard, nowMs);

  const hashSizeRaw = toInt(raw.hash_size);
  const hashSize = hashSizeRaw !== null && hashSizeRaw > 0 ? hashSizeRaw : null;
  const hashPrefix = publicKey.slice(0, (hashSize ?? 1) * 2).toUpperCase();

  const name = toStr(raw.name) ?? ("Node " + publicKey.slice(0, 8).toUpperCase());

  const lat = toNum(raw.lat);
  const lon = toNum(raw.lon);
  const hasLocation =
    lat !== null &&
    lon !== null &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0);

  const placementRegions = Array.isArray(raw.region_placement?.regions)
    ? raw.region_placement.regions.filter((r) => typeof r === "string" && r.trim().length > 0)
    : [];
  const declaredRegions = Array.isArray(raw.declared_regions)
    ? raw.declared_regions.filter((r) => typeof r === "string" && r.trim().length > 0)
    : [];
  const regions = Array.from(new Set([...placementRegions, ...declaredRegions])).sort();
  const regionBasis =
    typeof raw.region_placement?.basis === "string" ? raw.region_placement.basis : null;

  return {
    publicKey,
    name,
    role,
    status,
    lastHeard,
    lastSeen,
    effectiveLastHeard,
    firstSeen: toIso(raw.first_seen),
    advertCount: toInt(raw.advert_count),
    lat: hasLocation ? lat : null,
    lon: hasLocation ? lon : null,
    hasLocation,
    regions,
    regionBasis,
    relayActive: toBool(raw.relay_active),
    relayCount1h: toInt(raw.relay_count_1h),
    relayCount24h: toInt(raw.relay_count_24h),
    lastRelayed: toIso(raw.last_relayed),
    hashSize,
    hashPrefix,
    usefulnessGrade: toStr(raw.usefulness_grade),
    batteryMv: toNum(raw.battery_mv),
    temperatureC: toNum(raw.temperature_c),
    foreign: toBool(raw.foreign),
  };
}

async function fetchPage(offset) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const url = CORESCOPE_UPSTREAM_ENDPOINT + "?limit=" + PAGE_SIZE + "&offset=" + offset;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "MeshNodeWatchlist-PagesSync/1.0 (read-only scheduled sync)",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error("CoreScope HTTP " + res.status + " " + res.statusText);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const nowMs = Date.now();
  const seenKeys = new Map();
  let offset = 0;

  while (offset < SAFETY_CAP) {
    const page = await fetchPage(offset);
    if (!Array.isArray(page?.nodes)) {
      throw new Error("Unexpected CoreScope payload at offset " + offset);
    }
    for (const rawNode of page.nodes) {
      const normalized = normalizeNode(rawNode, nowMs);
      if (normalized) seenKeys.set(normalized.publicKey, normalized);
    }
    const hasMore =
      typeof page.has_more === "boolean" ? page.has_more : page.nodes.length >= PAGE_SIZE;
    if (!hasMore) break;
    offset += PAGE_SIZE;
  }

  const nodes = Array.from(seenKeys.values());
  const counts = { companions: 0, repeaters: 0, rooms: 0, sensors: 0, other: 0 };
  const regionSet = new Set();

  for (const node of nodes) {
    if (node.role === "companion") counts.companions += 1;
    else if (node.role === "repeater") counts.repeaters += 1;
    else if (node.role === "room") counts.rooms += 1;
    else if (node.role === "sensor") counts.sensors += 1;
    else counts.other += 1;
    for (const r of node.regions) regionSet.add(r);
  }

  const payload = {
    nodes,
    total: nodes.length,
    counts,
    regions: Array.from(regionSet).sort(),
    fetchedAt: new Date(nowMs).toISOString(),
    cached: true,
    cacheAgeSec: 0,
    cacheTtlSec: 900,
    sourceUrl: CORESCOPE_SOURCE_PAGE_URL,
    upstreamEndpoint: CORESCOPE_UPSTREAM_ENDPOINT,
    statusThresholdNote: CORESCOPE_STATUS_THRESHOLD_NOTE,
  };

  const outPath = path.resolve("artifacts/mesh-watchlist/public/data/nodes.json");
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(payload), "utf8");
  console.log("Synced " + nodes.length + " nodes to " + outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
