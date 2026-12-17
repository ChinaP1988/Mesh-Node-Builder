import type { MeshNode, MeshNodeStatus } from "@workspace/api-client-react";

export const WATCHLIST_KEY = "mesh-watchlist:items:v1";
export const SNAPSHOTS_KEY = "mesh-watchlist:snapshots:v1";

export interface WatchlistItem {
  publicKey: string;
  savedName: string;
  addedAt: string;
  note?: string;
}

export interface ObservedValues {
  observedAt: string;
  status: MeshNodeStatus | null;
  name: string | null;
  role: string | null;
  effectiveLastHeard: string | null;
  advertCount: number | null;
  relayCount24h: number | null;
  regions: string[];
  lat: number | null;
  lon: number | null;
  usefulnessGrade: string | null;
  presentInUpstream: boolean;
}

export interface NodeObservationSnapshot {
  publicKey: string;
  previous: ObservedValues | null;
  latest: ObservedValues;
}

export type NodeChangeKind =
  | "baseline"
  | "status"
  | "name"
  | "role"
  | "regions"
  | "lastHeard"
  | "adverts"
  | "relays24h"
  | "location"
  | "grade"
  | "missing"
  | "reappeared";

export interface NodeChangeDiff {
  kind: NodeChangeKind;
  label: string;
  from?: string;
  to?: string;
}

export interface WatchlistExportPayload {
  schemaVersion: 1;
  exportedAt: string;
  source: "chicagolandmesh-corescope";
  nodes: WatchlistItem[];
}

function getStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

const HEX_RE = /^[0-9a-fA-F]{8,128}$/;

function isValidItem(v: unknown): v is WatchlistItem {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.publicKey === "string" && HEX_RE.test(o.publicKey) && typeof o.savedName === "string" && typeof o.addedAt === "string";
}

export function loadWatchlist(storage?: Storage): WatchlistItem[] {
  const s = getStorage(storage);
  if (!s) return [];
  try {
    const raw = s.getItem(WATCHLIST_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidItem);
  } catch {
    return [];
  }
}

export function saveWatchlist(items: WatchlistItem[], storage?: Storage): void {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(WATCHLIST_KEY, JSON.stringify(items));
  } catch {
    /* storage full or blocked */
  }
}

export function addToWatchlist(
  items: WatchlistItem[],
  node: Pick<MeshNode, "publicKey" | "name">,
  nowIso: string = new Date().toISOString(),
): WatchlistItem[] {
  const key = node.publicKey.toLowerCase();
  if (items.some((i) => i.publicKey.toLowerCase() === key)) return items;
  return [...items, { publicKey: node.publicKey, savedName: node.name, addedAt: nowIso }];
}

export function removeFromWatchlist(items: WatchlistItem[], publicKey: string): WatchlistItem[] {
  const key = publicKey.toLowerCase();
  return items.filter((i) => i.publicKey.toLowerCase() !== key);
}

export function loadSnapshots(storage?: Storage): Record<string, NodeObservationSnapshot> {
  const s = getStorage(storage);
  if (!s) return {};
  try {
    const raw = s.getItem(SNAPSHOTS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, NodeObservationSnapshot>;
  } catch {
    return {};
  }
}

export function saveSnapshots(snapshots: Record<string, NodeObservationSnapshot>, storage?: Storage): void {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(SNAPSHOTS_KEY, JSON.stringify(snapshots));
  } catch {
    /* ignore */
  }
}

function toObserved(node: MeshNode | undefined, observedAt: string, prev: ObservedValues | null): ObservedValues {
  if (!node) {
    return {
      ...(prev ?? {
        status: null, name: null, role: null, effectiveLastHeard: null, advertCount: null,
        relayCount24h: null, regions: [], lat: null, lon: null, usefulnessGrade: null,
      }),
      observedAt,
      presentInUpstream: false,
    };
  }
  return {
    observedAt,
    status: node.status,
    name: node.name,
    role: node.role,
    effectiveLastHeard: node.effectiveLastHeard,
    advertCount: node.advertCount,
    relayCount24h: node.relayCount24h,
    regions: [...node.regions].sort(),
    lat: node.lat,
    lon: node.lon,
    usefulnessGrade: node.usefulnessGrade,
    presentInUpstream: true,
  };
}

const fmt = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : String(v));

function delta(a: number | null, b: number | null): string {
  if (a === null || b === null) return "";
  const d = b - a;
  return d > 0 ? ` (+${d})` : ` (${d})`;
}

export function diffObserved(prev: ObservedValues, next: ObservedValues): NodeChangeDiff[] {
  const out: NodeChangeDiff[] = [];
  if (prev.presentInUpstream && !next.presentInUpstream) {
    out.push({ kind: "missing", label: "Missing from upstream list" });
    return out;
  }
  if (!prev.presentInUpstream && next.presentInUpstream) {
    out.push({ kind: "reappeared", label: "Reappeared in upstream list" });
  }
  if (!next.presentInUpstream) return out;
  if (prev.status !== next.status) out.push({ kind: "status", label: "Status changed", from: fmt(prev.status), to: fmt(next.status) });
  if (prev.name !== next.name) out.push({ kind: "name", label: "Name changed", from: fmt(prev.name), to: fmt(next.name) });
  if (prev.role !== next.role) out.push({ kind: "role", label: "Role changed", from: fmt(prev.role), to: fmt(next.role) });
  const pr = [...(prev.regions ?? [])].sort().join(", ");
  const nr = [...(next.regions ?? [])].sort().join(", ");
  if (pr !== nr) out.push({ kind: "regions", label: "Regions changed", from: pr || "none", to: nr || "none" });
  if (prev.effectiveLastHeard !== next.effectiveLastHeard && next.effectiveLastHeard)
    out.push({ kind: "lastHeard", label: "Heard again", from: fmt(prev.effectiveLastHeard), to: next.effectiveLastHeard });
  if (prev.advertCount !== next.advertCount)
    out.push({ kind: "adverts", label: `Advert count${delta(prev.advertCount, next.advertCount)}`, from: fmt(prev.advertCount), to: fmt(next.advertCount) });
  if (prev.relayCount24h !== next.relayCount24h)
    out.push({ kind: "relays24h", label: `Relays 24h${delta(prev.relayCount24h, next.relayCount24h)}`, from: fmt(prev.relayCount24h), to: fmt(next.relayCount24h) });
  if (prev.lat !== next.lat || prev.lon !== next.lon)
    out.push({ kind: "location", label: "Location changed", from: prev.lat === null ? "none" : `${prev.lat}, ${prev.lon}`, to: next.lat === null ? "none" : `${next.lat}, ${next.lon}` });
  if (prev.usefulnessGrade !== next.usefulnessGrade)
    out.push({ kind: "grade", label: "Usefulness grade changed", from: fmt(prev.usefulnessGrade), to: fmt(next.usefulnessGrade) });
  return out;
}

export function recordObservationAndDiff(
  watchedKeys: string[],
  nodes: MeshNode[],
  existingSnapshots: Record<string, NodeObservationSnapshot>,
  observedAtIso: string,
): { nextSnapshots: Record<string, NodeObservationSnapshot>; diffs: Record<string, NodeChangeDiff[]> } {
  const byKey = new Map(nodes.map((n) => [n.publicKey.toLowerCase(), n]));
  const nextSnapshots: Record<string, NodeObservationSnapshot> = { ...existingSnapshots };
  const diffs: Record<string, NodeChangeDiff[]> = {};
  for (const key of watchedKeys) {
    const node = byKey.get(key.toLowerCase());
    const existing = existingSnapshots[key];
    if (!existing) {
      nextSnapshots[key] = { publicKey: key, previous: null, latest: toObserved(node, observedAtIso, null) };
      diffs[key] = [{ kind: "baseline", label: "Baseline saved — changes will appear after next refresh" }];
      continue;
    }
    const latest = toObserved(node, observedAtIso, existing.latest);
    nextSnapshots[key] = { publicKey: key, previous: existing.latest, latest };
    diffs[key] = diffObserved(existing.latest, latest);
  }
  return { nextSnapshots, diffs };
}

export function buildExportPayload(items: WatchlistItem[], exportedAtIso: string = new Date().toISOString()): WatchlistExportPayload {
  return { schemaVersion: 1, exportedAt: exportedAtIso, source: "chicagolandmesh-corescope", nodes: items.map((i) => ({ ...i })) };
}

export function parseAndValidateImportJson(
  rawJson: string,
): { ok: true; data: WatchlistExportPayload } | { ok: false; errors: string[] } {
  if (!rawJson || !rawJson.trim()) return { ok: false, errors: ["The file or pasted text is empty."] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (e) {
    return { ok: false, errors: [`Not valid JSON: ${e instanceof Error ? e.message : "syntax error"}.`] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { ok: false, errors: ["Expected a JSON object with schemaVersion and nodes fields."] };
  const o = parsed as Record<string, unknown>;
  const errors: string[] = [];
  if (o.schemaVersion !== 1) errors.push(`Unsupported schemaVersion: expected 1, got ${JSON.stringify(o.schemaVersion ?? null)}.`);
  if (!Array.isArray(o.nodes)) {
    errors.push("Missing a \"nodes\" array.");
    return { ok: false, errors };
  }
  const nowIso = new Date().toISOString();
  const nodes: WatchlistItem[] = [];
  const seen = new Set<string>();
  o.nodes.forEach((n, idx) => {
    const where = `Node #${idx + 1}`;
    if (!n || typeof n !== "object" || Array.isArray(n)) {
      errors.push(`${where}: must be an object.`);
      return;
    }
    const r = n as Record<string, unknown>;
    if (typeof r.publicKey !== "string" || !r.publicKey.trim()) {
      errors.push(`${where}: publicKey is missing.`);
      return;
    }
    const pk = r.publicKey.trim();
    if (!HEX_RE.test(pk)) {
      errors.push(`${where}: publicKey must be 8–128 hexadecimal characters.`);
      return;
    }
    if (typeof r.savedName !== "string") {
      errors.push(`${where}: savedName must be a string.`);
      return;
    }
    if (r.note !== undefined && typeof r.note !== "string") {
      errors.push(`${where}: note must be a string if present.`);
      return;
    }
    let addedAt = nowIso;
    if (typeof r.addedAt === "string" && !Number.isNaN(Date.parse(r.addedAt))) addedAt = new Date(r.addedAt).toISOString();
    if (seen.has(pk.toLowerCase())) return;
    seen.add(pk.toLowerCase());
    const item: WatchlistItem = { publicKey: pk, savedName: r.savedName, addedAt };
    if (typeof r.note === "string") item.note = r.note;
    nodes.push(item);
  });
  if (errors.length) return { ok: false, errors };
  const exportedAt = typeof o.exportedAt === "string" ? o.exportedAt : nowIso;
  return { ok: true, data: { schemaVersion: 1, exportedAt, source: "chicagolandmesh-corescope", nodes } };
}

export function mergeWatchlists(
  existing: WatchlistItem[],
  incoming: WatchlistItem[],
  mode: "merge" | "replace",
): { items: WatchlistItem[]; addedCount: number; skippedDuplicates: number } {
  if (mode === "replace") {
    const seen = new Set<string>();
    const items = incoming.filter((i) => {
      const k = i.publicKey.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { items, addedCount: items.length, skippedDuplicates: incoming.length - items.length };
  }
  const keys = new Set(existing.map((i) => i.publicKey.toLowerCase()));
  const items = [...existing];
  let addedCount = 0;
  let skippedDuplicates = 0;
  for (const i of incoming) {
    const k = i.publicKey.toLowerCase();
    if (keys.has(k)) {
      skippedDuplicates++;
      continue;
    }
    keys.add(k);
    items.push(i);
    addedCount++;
  }
  return { items, addedCount, skippedDuplicates };
}
