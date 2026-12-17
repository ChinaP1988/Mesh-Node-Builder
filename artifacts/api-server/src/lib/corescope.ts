import { z } from "zod/v4";

/**
 * Verified Chicagoland Mesh CoreScope upstream data source.
 *
 * Discovery evidence (verified 2026-12-17):
 * 1. https://chicagolandmesh.org/corescope/nodes/ embeds:
 *    <iframe id="corescope" src="https://corescope.chicagolandmesh.org/#/nodes?embed=1">
 * 2. https://corescope.chicagolandmesh.org/deployment.js sets apiBase: '' (same origin).
 * 3. https://corescope.chicagolandmesh.org/nodes.js (loadNodes) paginates:
 *    GET https://corescope.chicagolandmesh.org/api/nodes?limit=500&offset=<n>
 *    exiting when `has_more === false` (server clamps limit to 500, safety cap 10,000).
 * 4. https://corescope.chicagolandmesh.org/roles.js defines HEALTH_THRESHOLDS:
 *    - repeater / room (infra): silent/stale after 72h (259,200,000 ms)
 *    - companion / sensor / other: silent/stale after 24h (86,400,000 ms)
 *    based on the newest of `last_heard` and `last_seen`.
 * 5. Cross-origin browser fetches lack Access-Control-Allow-Origin headers,
 *    so this read-only server proxy fetches, validates, and caches responses for 90s.
 */
export const CORESCOPE_SOURCE_PAGE_URL = "https://chicagolandmesh.org/corescope/nodes/";
export const CORESCOPE_UPSTREAM_ENDPOINT = "https://corescope.chicagolandmesh.org/api/nodes";
export const CORESCOPE_STATUS_THRESHOLD_NOTE =
  "Active status matches CoreScope rules: repeaters and rooms heard within 72h; companions and other roles heard within 24h (using newest of last_heard and last_seen).";

export const PAGE_SIZE = 500;
export const SAFETY_CAP = 10_000;
export const REQUEST_TIMEOUT_MS = 10_000;
export const CACHE_TTL_MS = 90_000; // 90 seconds polite cache
export const FORCE_COOLDOWN_MS = 15_000; // minimum 15s between forced upstream fetches

const INFRA_SILENT_MS = 72 * 60 * 60 * 1000; // 72h (roles.js HEALTH_THRESHOLDS.infraSilentMs)
const NODE_SILENT_MS = 24 * 60 * 60 * 1000; // 24h (roles.js HEALTH_THRESHOLDS.nodeSilentMs)

export type MeshNodeRole = "repeater" | "companion" | "room" | "sensor" | "unknown";
export type MeshNodeStatus = "active" | "stale";

export interface NormalizedMeshNode {
  publicKey: string;
  name: string;
  role: MeshNodeRole;
  status: MeshNodeStatus;
  lastHeard: string | null;
  lastSeen: string | null;
  effectiveLastHeard: string | null;
  firstSeen: string | null;
  advertCount: number | null;
  lat: number | null;
  lon: number | null;
  hasLocation: boolean;
  regions: string[];
  regionBasis: string | null;
  relayActive: boolean | null;
  relayCount1h: number | null;
  relayCount24h: number | null;
  lastRelayed: string | null;
  hashSize: number | null;
  hashPrefix: string;
  usefulnessGrade: string | null;
  batteryMv: number | null;
  temperatureC: number | null;
  foreign: boolean | null;
}

export interface MeshRoleCounts {
  companions: number;
  repeaters: number;
  rooms: number;
  sensors: number;
  other: number;
}

export interface MeshNodesPayload {
  nodes: NormalizedMeshNode[];
  total: number;
  counts: MeshRoleCounts;
  regions: string[];
  fetchedAt: string;
  cached: boolean;
  cacheAgeSec: number;
  cacheTtlSec: number;
  sourceUrl: string;
  upstreamEndpoint: string;
  statusThresholdNote: string;
}

export class UpstreamError extends Error {
  readonly statusCode: 429 | 502 | 504;
  readonly code: string;
  readonly retryAfterSec: number | null;

  constructor(
    statusCode: 429 | 502 | 504,
    code: string,
    message: string,
    retryAfterSec: number | null = null,
  ) {
    super(message);
    this.name = "UpstreamError";
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

const upstreamRegionPlacementSchema = z
  .object({
    basis: z.string().nullable().optional(),
    regions: z.array(z.string()).nullable().optional(),
    hops: z.number().nullable().optional(),
  })
  .passthrough()
  .nullable()
  .optional();

const upstreamPageSchema = z
  .object({
    nodes: z.array(z.record(z.string(), z.unknown())),
    total: z.number().optional(),
    has_more: z.boolean().optional(),
    counts: z
      .object({
        companions: z.number().optional(),
        repeaters: z.number().optional(),
        rooms: z.number().optional(),
        sensors: z.number().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

function toNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNullableIsoTimestamp(value: unknown): string | null {
  const s = toNullableString(value);
  if (!s) return null;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

function toNullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function toNullableInt(value: unknown): number | null {
  const n = toNullableNumber(value);
  return n === null ? null : Math.trunc(n);
}

function toNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function normalizeRole(value: unknown): MeshNodeRole {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "repeater" || raw === "companion" || raw === "room" || raw === "sensor") {
    return raw;
  }
  return "unknown";
}

function computeEffectiveLastHeard(lastHeard: string | null, lastSeen: string | null): string | null {
  const heardMs = lastHeard ? Date.parse(lastHeard) : Number.NaN;
  const seenMs = lastSeen ? Date.parse(lastSeen) : Number.NaN;

  if (!Number.isNaN(heardMs) && !Number.isNaN(seenMs)) {
    return new Date(Math.max(heardMs, seenMs)).toISOString();
  }
  if (!Number.isNaN(heardMs)) return new Date(heardMs).toISOString();
  if (!Number.isNaN(seenMs)) return new Date(seenMs).toISOString();
  return null;
}

export function computeNodeStatus(
  role: MeshNodeRole,
  effectiveLastHeard: string | null,
  nowMs: number = Date.now(),
): MeshNodeStatus {
  if (!effectiveLastHeard) return "stale";
  const heardMs = Date.parse(effectiveLastHeard);
  if (Number.isNaN(heardMs)) return "stale";
  const thresholdMs = role === "repeater" || role === "room" ? INFRA_SILENT_MS : NODE_SILENT_MS;
  return nowMs - heardMs < thresholdMs ? "active" : "stale";
}

export function normalizeCoreScopeNode(
  raw: Record<string, unknown>,
  nowMs: number = Date.now(),
): NormalizedMeshNode | null {
  const publicKey = toNullableString(raw["public_key"]);
  if (!publicKey) return null;

  const role = normalizeRole(raw["role"]);
  const lastHeard = toNullableIsoTimestamp(raw["last_heard"]);
  const lastSeen = toNullableIsoTimestamp(raw["last_seen"]);
  const effectiveLastHeard = computeEffectiveLastHeard(lastHeard, lastSeen);
  const status = computeNodeStatus(role, effectiveLastHeard, nowMs);

  const hashSizeRaw = toNullableInt(raw["hash_size"]);
  const hashSize = hashSizeRaw !== null && hashSizeRaw > 0 ? hashSizeRaw : null;
  const prefixBytes = hashSize ?? 1;
  const hashPrefix = publicKey.slice(0, prefixBytes * 2).toUpperCase();

  const rawName = toNullableString(raw["name"]);
  const name = rawName ?? `Node ${publicKey.slice(0, 8).toUpperCase()}`;

  const lat = toNullableNumber(raw["lat"]);
  const lon = toNullableNumber(raw["lon"]);
  const hasLocation =
    lat !== null &&
    lon !== null &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0);

  const placementParsed = upstreamRegionPlacementSchema.safeParse(raw["region_placement"]);
  const placementRegions =
    placementParsed.success && Array.isArray(placementParsed.data?.regions)
      ? placementParsed.data.regions.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
      : [];

  const declaredRegions = Array.isArray(raw["declared_regions"])
    ? raw["declared_regions"].filter((r): r is string => typeof r === "string" && r.trim().length > 0)
    : [];

  const regions = Array.from(new Set([...placementRegions, ...declaredRegions])).sort();
  const regionBasis =
    placementParsed.success && typeof placementParsed.data?.basis === "string"
      ? placementParsed.data.basis
      : null;

  return {
    publicKey,
    name,
    role,
    status,
    lastHeard,
    lastSeen,
    effectiveLastHeard,
    firstSeen: toNullableIsoTimestamp(raw["first_seen"]),
    advertCount: toNullableInt(raw["advert_count"]),
    lat: hasLocation ? lat : null,
    lon: hasLocation ? lon : null,
    hasLocation,
    regions,
    regionBasis,
    relayActive: toNullableBoolean(raw["relay_active"]),
    relayCount1h: toNullableInt(raw["relay_count_1h"]),
    relayCount24h: toNullableInt(raw["relay_count_24h"]),
    lastRelayed: toNullableIsoTimestamp(raw["last_relayed"]),
    hashSize,
    hashPrefix,
    usefulnessGrade: toNullableString(raw["usefulness_grade"]),
    batteryMv: toNullableNumber(raw["battery_mv"]),
    temperatureC: toNullableNumber(raw["temperature_c"]),
    foreign: toNullableBoolean(raw["foreign"]),
  };
}

export function parseUpstreamNodesPage(json: unknown, nowMs: number = Date.now()): {
  nodes: NormalizedMeshNode[];
  hasMore: boolean;
  skippedCount: number;
} {
  const parsed = upstreamPageSchema.safeParse(json);
  if (!parsed.success) {
    throw new UpstreamError(
      502,
      "UPSTREAM_INVALID_SCHEMA",
      "CoreScope returned an unexpected JSON structure for /api/nodes.",
    );
  }

  const nodes: NormalizedMeshNode[] = [];
  let skippedCount = 0;
  for (const rawNode of parsed.data.nodes) {
    const normalized = normalizeCoreScopeNode(rawNode, nowMs);
    if (normalized) {
      nodes.push(normalized);
    } else {
      skippedCount += 1;
    }
  }

  const hasMore =
    typeof parsed.data.has_more === "boolean"
      ? parsed.data.has_more
      : parsed.data.nodes.length >= PAGE_SIZE;

  return { nodes, hasMore, skippedCount };
}

function summarizeNodes(nodes: NormalizedMeshNode[]): {
  counts: MeshRoleCounts;
  regions: string[];
} {
  const counts: MeshRoleCounts = {
    companions: 0,
    repeaters: 0,
    rooms: 0,
    sensors: 0,
    other: 0,
  };
  const regionSet = new Set<string>();

  for (const node of nodes) {
    if (node.role === "companion") counts.companions += 1;
    else if (node.role === "repeater") counts.repeaters += 1;
    else if (node.role === "room") counts.rooms += 1;
    else if (node.role === "sensor") counts.sensors += 1;
    else counts.other += 1;

    for (const r of node.regions) {
      regionSet.add(r);
    }
  }

  return {
    counts,
    regions: Array.from(regionSet).sort(),
  };
}

async function fetchSinglePage(
  offset: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = `${CORESCOPE_UPSTREAM_ENDPOINT}?limit=${PAGE_SIZE}&offset=${offset}`;

  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "MeshNodeWatchlist/1.0 (private personal dashboard; read-only)",
      },
      signal: controller.signal,
    });

    if (res.status === 429) {
      const retryHeader = res.headers.get("retry-after");
      const retrySec = retryHeader ? Number.parseInt(retryHeader, 10) : Number.NaN;
      throw new UpstreamError(
        429,
        "UPSTREAM_RATE_LIMITED",
        "CoreScope rate-limited the request. Please wait before refreshing again.",
        Number.isFinite(retrySec) ? retrySec : 60,
      );
    }

    if (!res.ok) {
      throw new UpstreamError(
        502,
        "UPSTREAM_HTTP_ERROR",
        `CoreScope returned HTTP ${res.status} (${res.statusText || "error"}).`,
      );
    }

    try {
      return await res.json();
    } catch {
      throw new UpstreamError(
        502,
        "UPSTREAM_INVALID_JSON",
        "CoreScope returned a non-JSON or malformed response body.",
      );
    }
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new UpstreamError(
        504,
        "UPSTREAM_TIMEOUT",
        `Timed out waiting for CoreScope after ${Math.round(timeoutMs / 1000)}s.`,
      );
    }
    throw new UpstreamError(
      502,
      "UPSTREAM_NETWORK_ERROR",
      "Could not reach corescope.chicagolandmesh.org. Check network connectivity or try again shortly.",
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAllCoreScopeNodes(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<Omit<MeshNodesPayload, "cached" | "cacheAgeSec">> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const nowMs = options?.nowMs ?? Date.now();

  const seenKeys = new Map<string, NormalizedMeshNode>();
  let offset = 0;

  while (offset < SAFETY_CAP) {
    const rawJson = await fetchSinglePage(offset, fetchImpl, timeoutMs);
    const page = parseUpstreamNodesPage(rawJson, nowMs);

    for (const node of page.nodes) {
      seenKeys.set(node.publicKey, node);
    }

    if (!page.hasMore) break;
    offset += PAGE_SIZE;
  }

  const nodes = Array.from(seenKeys.values());
  const { counts, regions } = summarizeNodes(nodes);

  return {
    nodes,
    total: nodes.length,
    counts,
    regions,
    fetchedAt: new Date(nowMs).toISOString(),
    cacheTtlSec: Math.round(CACHE_TTL_MS / 1000),
    sourceUrl: CORESCOPE_SOURCE_PAGE_URL,
    upstreamEndpoint: CORESCOPE_UPSTREAM_ENDPOINT,
    statusThresholdNote: CORESCOPE_STATUS_THRESHOLD_NOTE,
  };
}

interface CacheEntry {
  data: Omit<MeshNodesPayload, "cached" | "cacheAgeSec">;
  fetchedAtMs: number;
}

let cacheEntry: CacheEntry | null = null;
let inFlightFetch: Promise<CacheEntry> | null = null;

export function resetCoreScopeCache(): void {
  cacheEntry = null;
  inFlightFetch = null;
}

export async function getCoreScopeNodesCached(options?: {
  force?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<MeshNodesPayload> {
  const nowMs = options?.nowMs ?? Date.now();
  const force = options?.force === true;

  if (cacheEntry) {
    const ageMs = Math.max(0, nowMs - cacheEntry.fetchedAtMs);
    const withinTtl = ageMs < CACHE_TTL_MS;
    const withinForceCooldown = ageMs < FORCE_COOLDOWN_MS;

    if ((!force && withinTtl) || (force && withinForceCooldown)) {
      return {
        ...cacheEntry.data,
        cached: true,
        cacheAgeSec: Math.floor(ageMs / 1000),
      };
    }
  }

  if (!inFlightFetch) {
    inFlightFetch = fetchAllCoreScopeNodes({
      fetchImpl: options?.fetchImpl,
      nowMs,
    })
      .then((data) => {
        const entry: CacheEntry = { data, fetchedAtMs: nowMs };
        cacheEntry = entry;
        return entry;
      })
      .finally(() => {
        inFlightFetch = null;
      });
  }

  const entry = await inFlightFetch;
  const ageMs = Math.max(0, nowMs - entry.fetchedAtMs);
  return {
    ...entry.data,
    cached: false,
    cacheAgeSec: Math.floor(ageMs / 1000),
  };
}
