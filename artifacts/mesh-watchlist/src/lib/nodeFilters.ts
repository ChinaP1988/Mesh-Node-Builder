import type { MeshNode } from "@workspace/api-client-react";

export type RoleFilter = "all" | "repeater" | "companion" | "room" | "sensor" | "unknown";
export type StatusFilter = "all" | "active" | "stale";
export type LocationFilter = "all" | "yes" | "no";
export type SortKey = "lastHeard" | "name" | "adverts" | "relays24h";

export interface NodeFilterState {
  search: string;
  role: RoleFilter;
  status: StatusFilter;
  region: string;
  hasLocation: LocationFilter;
  sort: SortKey;
}

export const DEFAULT_FILTERS: NodeFilterState = {
  search: "",
  role: "all",
  status: "all",
  region: "all",
  hasLocation: "all",
  sort: "lastHeard",
};

const ts = (v: string | null) => {
  if (!v) return -Infinity;
  const t = Date.parse(v);
  return Number.isNaN(t) ? -Infinity : t;
};

export function filterAndSortNodes(nodes: MeshNode[], filters: NodeFilterState): MeshNode[] {
  const q = filters.search.trim().toLowerCase();
  const out = nodes.filter((n) => {
    if (q && !(n.name.toLowerCase().includes(q) || n.publicKey.toLowerCase().includes(q) || n.hashPrefix.toLowerCase().includes(q))) return false;
    if (filters.role !== "all" && n.role !== filters.role) return false;
    if (filters.status !== "all" && n.status !== filters.status) return false;
    if (filters.region !== "all" && !n.regions.includes(filters.region)) return false;
    if (filters.hasLocation === "yes" && !n.hasLocation) return false;
    if (filters.hasLocation === "no" && n.hasLocation) return false;
    return true;
  });
  const byName = (a: MeshNode, b: MeshNode) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  out.sort((a, b) => {
    switch (filters.sort) {
      case "name":
        return byName(a, b);
      case "adverts":
        return (b.advertCount ?? -1) - (a.advertCount ?? -1) || byName(a, b);
      case "relays24h":
        return (b.relayCount24h ?? -1) - (a.relayCount24h ?? -1) || byName(a, b);
      default:
        return ts(b.effectiveLastHeard) - ts(a.effectiveLastHeard) || byName(a, b);
    }
  });
  return out;
}
