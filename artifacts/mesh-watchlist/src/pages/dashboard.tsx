import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetMeshNodes,
  getGetMeshNodesQueryKey,
  getMeshNodes,
  type MeshNode,
  type MeshNodesResponse,
} from "@workspace/api-client-react";
import {
  AlertTriangle,
  Download,
  ExternalLink,
  HardDrive,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Search,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  addToWatchlist,
  buildExportPayload,
  diffObserved,
  loadSnapshots,
  loadWatchlist,
  mergeWatchlists,
  parseAndValidateImportJson,
  recordObservationAndDiff,
  removeFromWatchlist,
  saveSnapshots,
  saveWatchlist,
  type NodeChangeDiff,
  type NodeObservationSnapshot,
  type WatchlistExportPayload,
  type WatchlistItem,
} from "@/lib/watchlist";
import { DEFAULT_FILTERS, filterAndSortNodes, type NodeFilterState } from "@/lib/nodeFilters";
import { RoleTag, StatusPill, WatchButton, absTime, relTime } from "@/components/node-bits";

const SOURCE_URL = "https://chicagolandmesh.org/corescope/nodes/";
const AUTO_KEY = "mesh-watchlist:auto-refresh:v1";
type AutoMode = "off" | "5" | "15";

function errMessage(e: unknown): string {
  if (!e) return "Unknown error";
  const anyE = e as { data?: { error?: string }; message?: string; status?: number };
  if (anyE.data && typeof anyE.data === "object" && anyE.data.error) return anyE.data.error;
  if (anyE.message) return anyE.message;
  return "Request failed";
}

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-[15px] font-semibold">{children}</dd>
    </div>
  );
}

const selectCls =
  "w-full rounded-md border-2 border-input bg-card px-2.5 py-2 text-sm font-semibold text-foreground";

export default function Dashboard() {
  const queryClient = useQueryClient();
  const online = useOnline();
  const queryKey = getGetMeshNodesQueryKey();
  const query = useGetMeshNodes(undefined, {
    query: { queryKey, staleTime: Infinity, refetchOnWindowFocus: false, retry: 1 },
  });
  const data: MeshNodesResponse | undefined = query.data;

  const [items, setItems] = useState<WatchlistItem[]>(() => loadWatchlist());
  const [snapshots, setSnapshots] = useState<Record<string, NodeObservationSnapshot>>(() => loadSnapshots());
  const [view, setView] = useState<"watch" | "all">(() => (loadWatchlist().length > 0 ? "watch" : "all"));
  const [filters, setFilters] = useState<NodeFilterState>(DEFAULT_FILTERS);
  const [limit, setLimit] = useState(60);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [lastSuccess, setLastSuccess] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [undo, setUndo] = useState<{ item: WatchlistItem; index: number } | null>(null);
  const [auto, setAuto] = useState<AutoMode>(() => {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem(AUTO_KEY) : null;
    return v === "5" || v === "15" ? v : "off";
  });
  const [paused, setPaused] = useState(false);
  const [nextAt, setNextAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  const say = useCallback((msg: string) => {
    setAnnounce("");
    window.setTimeout(() => setAnnounce(msg), 30);
  }, []);

  // persist watchlist
  useEffect(() => saveWatchlist(items), [items]);
  useEffect(() => {
    try {
      localStorage.setItem(AUTO_KEY, auto);
    } catch {
      /* ignore */
    }
  }, [auto]);

  // record observations
  const processedAt = useRef<string | null>(null);
  const watchedKeysStr = items.map((i) => i.publicKey).join("|");
  useEffect(() => {
    if (!data) return;
    const keys = watchedKeysStr ? watchedKeysStr.split("|") : [];
    const isNew = processedAt.current !== data.fetchedAt;
    const current = loadSnapshots();
    const target = isNew ? keys : keys.filter((k) => !current[k]);
    if (isNew) {
      processedAt.current = data.fetchedAt;
      setLastSuccess(data.fetchedAt);
    }
    if (target.length === 0) return;
    const { nextSnapshots } = recordObservationAndDiff(target, data.nodes, current, new Date().toISOString());
    saveSnapshots(nextSnapshots);
    setSnapshots(nextSnapshots);
  }, [data, watchedKeysStr]);

  const doRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await getMeshNodes({ force: true });
      queryClient.setQueryData(getGetMeshNodesQueryKey(), res);
      setRefreshError(null);
      say(`Refresh complete. ${res.total} nodes loaded${res.cached ? " from server cache" : ""}.`);
    } catch (e) {
      const msg = errMessage(e);
      setRefreshError(msg);
      say(`Refresh failed: ${msg}. Showing last good data if available.`);
    } finally {
      setRefreshing(false);
    }
  }, [queryClient, say]);

  const doRefreshRef = useRef(doRefresh);
  doRefreshRef.current = doRefresh;

  // auto refresh scheduling
  useEffect(() => {
    if (auto === "off" || paused) {
      setNextAt(null);
      return;
    }
    const ms = Number(auto) * 60_000;
    setNextAt(Date.now() + ms);
    const id = window.setInterval(() => {
      if (navigator.onLine) void doRefreshRef.current();
      setNextAt(Date.now() + ms);
    }, ms);
    return () => window.clearInterval(id);
  }, [auto, paused]);

  useEffect(() => {
    if (nextAt === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [nextAt]);

  // undo timer
  useEffect(() => {
    if (!undo) return;
    const id = window.setTimeout(() => setUndo(null), 9000);
    return () => window.clearTimeout(id);
  }, [undo]);

  const watchedSet = useMemo(() => new Set(items.map((i) => i.publicKey.toLowerCase())), [items]);
  const nodeByKey = useMemo(() => {
    const m = new Map<string, MeshNode>();
    data?.nodes.forEach((n) => m.set(n.publicKey.toLowerCase(), n));
    return m;
  }, [data]);

  const toggleWatch = useCallback(
    (node: Pick<MeshNode, "publicKey" | "name">) => {
      const key = node.publicKey.toLowerCase();
      if (watchedSet.has(key)) {
        const index = items.findIndex((i) => i.publicKey.toLowerCase() === key);
        const item = items[index];
        setItems(removeFromWatchlist(items, node.publicKey));
        if (item) setUndo({ item, index });
        say(`Removed ${node.name} from watchlist. Undo available.`);
      } else {
        setItems(addToWatchlist(items, node));
        say(`Added ${node.name} to watchlist.`);
      }
    },
    [items, watchedSet, say],
  );

  const doUndo = useCallback(() => {
    if (!undo) return;
    setItems((cur) => {
      if (cur.some((i) => i.publicKey.toLowerCase() === undo.item.publicKey.toLowerCase())) return cur;
      const next = [...cur];
      next.splice(Math.min(undo.index, next.length), 0, undo.item);
      return next;
    });
    say(`Restored ${undo.item.savedName} to watchlist.`);
    setUndo(null);
  }, [undo, say]);

  const exportJson = () => {
    const payload = buildExportPayload(items);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mesh-watchlist-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    say(`Exported ${items.length} watched node${items.length === 1 ? "" : "s"} as JSON.`);
  };

  const filtered = useMemo(() => (data ? filterAndSortNodes(data.nodes, filters) : []), [data, filters]);
  useEffect(() => setLimit(60), [filters]);

  const initialError = !data && query.isError;
  const initialLoading = !data && query.isLoading;
  const staleBanner = !!data && !!refreshError;
  const detailNode = detailKey ? nodeByKey.get(detailKey.toLowerCase()) : undefined;
  const detailItem = detailKey ? items.find((i) => i.publicKey.toLowerCase() === detailKey.toLowerCase()) : undefined;

  const watchedActive = items.filter((i) => nodeByKey.get(i.publicKey.toLowerCase())?.status === "active").length;
  const watchedStale = items.filter((i) => nodeByKey.get(i.publicKey.toLowerCase())?.status === "stale").length;
  const watchedMissing = data ? items.filter((i) => !nodeByKey.has(i.publicKey.toLowerCase())).length : 0;
  const countdown = nextAt ? Math.max(0, Math.round((nextAt - now) / 1000)) : null;

  return (
    <div className="min-h-[100dvh]">
      <div aria-live="polite" role="status" className="sr-only" data-testid="status-live">
        {announce}
      </div>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-card focus:p-2">
        Skip to content
      </a>

      {/* Header / console */}
      <header className="bg-sidebar text-sidebar-foreground">
        <div className="mx-auto max-w-6xl px-3 py-4 sm:px-6 sm:py-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <svg aria-hidden viewBox="0 0 48 48" className="h-11 w-11 shrink-0">
                <circle cx="24" cy="24" r="22" fill="none" stroke="hsl(14 86% 55%)" strokeWidth="2" />
                <circle cx="24" cy="24" r="14" fill="none" stroke="hsl(42 38% 94% / .35)" strokeWidth="1.5" />
                <circle cx="24" cy="24" r="6" fill="none" stroke="hsl(42 38% 94% / .35)" strokeWidth="1.5" />
                <g className="sweep">
                  <path d="M24 24 L24 2 A22 22 0 0 1 43 13 Z" fill="hsl(14 86% 55% / .35)" />
                </g>
                <circle cx="24" cy="24" r="2.5" fill="hsl(14 86% 55%)" />
              </svg>
              <div className="min-w-0">
                <p className="mono text-[10.5px] font-bold uppercase tracking-[0.2em] text-[hsl(14_86%_62%)]">Chicagoland Mesh · CoreScope</p>
                <h1 className="text-2xl font-extrabold leading-tight tracking-tight sm:text-3xl">Mesh Node Watchlist</h1>
              </div>
            </div>
            <a
              href={SOURCE_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="link-source"
              className="inline-flex items-center gap-2 rounded-md border-2 border-sidebar-foreground/40 px-3 py-2 text-sm font-semibold hover:bg-sidebar-accent"
            >
              Open source page <ExternalLink className="h-4 w-4" aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </div>

          {/* Status strip */}
          <div className="mt-5 grid gap-3 rounded-lg border border-sidebar-border bg-sidebar-accent/60 p-3 sm:grid-cols-[1fr_auto] sm:items-center">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 min-[420px]:grid-cols-2 md:grid-cols-4">
              <div>
                <dt className="mono text-[10px] uppercase tracking-[0.16em] text-sidebar-foreground/70">Link</dt>
                <dd className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold" data-testid="status-online">
                  {online ? (
                    <span className="inline-flex items-center gap-1.5 text-green-400">
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 rounded-full bg-green-400 shadow-[0_0_8px_rgba(74,222,128,0.9)] pulse-dot"
                      />
                      Online
                    </span>
                  ) : (
                    <>
                      <WifiOff className="h-4 w-4 text-[hsl(14_86%_62%)]" aria-hidden /> Browser offline
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt className="mono text-[10px] uppercase tracking-[0.16em] text-sidebar-foreground/70">Last successful refresh</dt>
                <dd className="mt-0.5 text-sm font-semibold" data-testid="text-last-refresh">
                  {lastSuccess ? `${absTime(lastSuccess)} · ${relTime(lastSuccess)}` : "—"}
                </dd>
              </div>
              <div>
                <dt className="mono text-[10px] uppercase tracking-[0.16em] text-sidebar-foreground/70">Server cache</dt>
                <dd className="mt-0.5 text-sm font-semibold" data-testid="text-cache">
                  {data ? (data.cached ? `Cached · ${data.cacheAgeSec}s old (TTL ${data.cacheTtlSec}s)` : `Fresh from upstream`) : "—"}
                </dd>
              </div>
              <div>
                <dt className="mono text-[10px] uppercase tracking-[0.16em] text-sidebar-foreground/70">Auto-refresh</dt>
                <dd className="mt-0.5 text-sm font-semibold" data-testid="text-auto">
                  {auto === "off" ? "Manual" : paused ? `Paused (every ${auto} min)` : `Next in ${Math.floor((countdown ?? 0) / 60)}:${String((countdown ?? 0) % 60).padStart(2, "0")}`}
                </dd>
              </div>
            </dl>
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="auto-select">Auto-refresh interval</label>
              <select
                id="auto-select"
                value={auto}
                onChange={(e) => {
                  setAuto(e.target.value as AutoMode);
                  setPaused(false);
                  say(e.target.value === "off" ? "Auto-refresh off." : `Auto-refresh every ${e.target.value} minutes.`);
                }}
                data-testid="select-auto-refresh"
                className="rounded-md border-2 border-sidebar-foreground/40 bg-sidebar px-2 py-2 text-sm font-semibold text-sidebar-foreground"
              >
                <option value="off">Manual</option>
                <option value="5">Every 5 min</option>
                <option value="15">Every 15 min</option>
              </select>
              {auto !== "off" && (
                <button
                  type="button"
                  onClick={() => {
                    setPaused((p) => !p);
                    say(paused ? "Auto-refresh resumed." : "Auto-refresh paused.");
                  }}
                  data-testid="button-pause-auto"
                  className="inline-flex items-center gap-1.5 rounded-md border-2 border-sidebar-foreground/40 px-3 py-2 text-sm font-semibold hover:bg-sidebar-accent"
                >
                  {paused ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />}
                  {paused ? "Resume" : "Pause"}
                </button>
              )}
              <button
                type="button"
                onClick={() => void doRefresh()}
                disabled={refreshing}
                data-testid="button-refresh"
                className="inline-flex items-center gap-2 rounded-md bg-sidebar-primary px-4 py-2 text-sm font-bold text-sidebar-primary-foreground hover:brightness-110 disabled:opacity-70"
              >
                <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} aria-hidden />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-6xl px-3 pb-28 pt-5 sm:px-6">
        {!online && (
          <div role="alert" className="mb-4 flex items-start gap-3 rounded-lg border-2 border-foreground bg-card p-3">
            <WifiOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <p className="text-sm"><strong>You are offline.</strong> Showing the last data loaded in this tab. Refresh will work once your connection returns.</p>
          </div>
        )}
        {staleBanner && (
          <div role="alert" data-testid="banner-stale" className="mb-4 flex flex-wrap items-start gap-3 rounded-lg border-2 border-[hsl(32_80%_42%)] bg-[hsl(42_95%_80%)] p-3 text-[hsl(28_70%_16%)]">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-bold">Data may be stale — the last refresh failed.</p>
              <p className="break-words">Reason: {refreshError}. Showing data from {absTime(lastSuccess)}.</p>
            </div>
            <button type="button" onClick={() => void doRefresh()} disabled={refreshing} data-testid="button-retry-stale" className="rounded-md border-2 border-current px-3 py-1.5 text-sm font-bold hover:bg-[hsl(42_95%_70%)]">
              {refreshing ? "Retrying…" : "Retry"}
            </button>
          </div>
        )}

        {/* Tabs + actions */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-b-2 border-foreground pb-0">
          <div role="tablist" aria-label="Node views" className="flex">
            {([
              ["watch", "My Watchlist", items.length],
              ["all", "All Nodes", data?.total ?? 0],
            ] as const).map(([k, label, n]) => (
              <button
                key={k}
                role="tab"
                id={`tab-${k}`}
                aria-selected={view === k}
                aria-controls={`panel-${k}`}
                onClick={() => setView(k)}
                data-testid={`tab-${k}`}
                className={cn(
                  "-mb-[2px] flex items-center gap-2 rounded-t-md border-2 px-3 py-2 text-sm font-bold sm:px-4 sm:text-base",
                  view === k ? "border-foreground border-b-background bg-background" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
                <span className={cn("mono rounded-sm px-1.5 text-xs", view === k ? "bg-primary text-primary-foreground" : "bg-muted")}>{n}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2 pb-2">
            <button type="button" onClick={() => setImportOpen(true)} data-testid="button-import" className="inline-flex items-center gap-1.5 rounded-md border-2 border-foreground/80 bg-card px-3 py-1.5 text-sm font-semibold hover:bg-muted">
              <Upload className="h-4 w-4" aria-hidden /> Import JSON
            </button>
            <button type="button" onClick={exportJson} disabled={items.length === 0} data-testid="button-export" className="inline-flex items-center gap-1.5 rounded-md border-2 border-foreground/80 bg-card px-3 py-1.5 text-sm font-semibold hover:bg-muted disabled:opacity-50">
              <Download className="h-4 w-4" aria-hidden /> Export JSON
            </button>
          </div>
        </div>

        {initialLoading && (
          <div className="mt-5 grid gap-3" aria-busy="true" aria-label="Loading nodes">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-24 animate-pulse rounded-lg border border-card-border bg-card" />
            ))}
          </div>
        )}

        {initialError && (
          <section className="mt-6 rounded-lg border-2 border-destructive bg-card p-6 text-center" data-testid="state-error">
            <AlertTriangle className="mx-auto h-8 w-8 text-destructive" aria-hidden />
            <h2 className="mt-2 text-xl font-extrabold">Could not reach CoreScope</h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              {online ? errMessage(query.error) : "Your browser is offline."} No node data has been loaded yet, so nothing is shown. Your watchlist is still saved locally.
            </p>
            <button type="button" onClick={() => void doRefresh()} disabled={refreshing} data-testid="button-retry" className="mt-4 rounded-md bg-primary px-4 py-2 font-bold text-primary-foreground">
              {refreshing ? "Retrying…" : "Retry"}
            </button>
          </section>
        )}

        {view === "watch" && (
          <section id="panel-watch" role="tabpanel" aria-labelledby="tab-watch" className="mt-5">
            <h2 className="sr-only">My Watchlist</h2>
            {items.length > 0 && (
              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 mono text-xs font-bold uppercase tracking-wider">
                <span className="text-green-700">{watchedActive} active</span>
                <span className="text-[hsl(28_80%_32%)]">{watchedStale} stale</span>
                {watchedMissing > 0 && <span className="text-destructive">{watchedMissing} missing</span>}
                <span className="text-muted-foreground">Stored in this browser only</span>
              </div>
            )}
            {items.length === 0 ? (
              <div className="rounded-lg border-2 border-dashed border-input bg-card/70 p-8 text-center" data-testid="state-empty-watchlist">
                <svg aria-hidden viewBox="0 0 120 60" className="mx-auto h-14 w-28 text-primary">
                  <path d="M10 50 L30 50 L40 20 L50 45 L60 10 L70 40 L80 30 L110 30" fill="none" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
                </svg>
                <h3 className="mt-3 text-xl font-extrabold">No nodes on watch yet</h3>
                <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                  Pick the repeaters and companions you care about from the directory. Your list lives in this browser and is not synced across devices.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button type="button" onClick={() => setView("all")} data-testid="button-browse-all" className="rounded-md bg-primary px-4 py-2 font-bold text-primary-foreground">Browse all nodes</button>
                  <button type="button" onClick={() => setImportOpen(true)} className="rounded-md border-2 border-foreground/80 px-4 py-2 font-bold">Import a list</button>
                </div>
              </div>
            ) : (
              <ul className="grid gap-3 md:grid-cols-2">
                {items.map((item, idx) => {
                  const node = nodeByKey.get(item.publicKey.toLowerCase());
                  const snap = snapshots[item.publicKey];
                  const diffs: NodeChangeDiff[] = !snap
                    ? []
                    : snap.previous
                      ? diffObserved(snap.previous, snap.latest)
                      : [{ kind: "baseline", label: "Baseline saved — changes will appear after next refresh" }];
                  const missing = !!data && !node;
                  return (
                    <li key={item.publicKey} className="rise" style={{ animationDelay: `${Math.min(idx, 10) * 35}ms` }}>
                      <article
                        className={cn(
                          "relative h-full overflow-hidden rounded-lg border-2 bg-card p-4 pl-5",
                          missing ? "border-destructive/60" : "border-card-border",
                        )}
                        data-testid={`card-watch-${item.publicKey}`}
                      >
                        <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1.5", missing ? "bg-destructive" : node?.status === "active" ? "bg-accent" : node ? "bg-[hsl(32_80%_45%)]" : "bg-muted")} />
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <h3 className="break-words text-lg font-extrabold leading-tight">
                              <button type="button" onClick={() => setDetailKey(item.publicKey)} className="text-left underline-offset-4 hover:underline" data-testid={`button-open-${item.publicKey}`}>
                                {node?.name ?? item.savedName}
                              </button>
                            </h3>
                            <p className="mono mt-0.5 truncate text-xs text-muted-foreground">{item.publicKey.slice(0, 16)}…</p>
                          </div>
                          <WatchButton watched name={node?.name ?? item.savedName} onToggle={() => toggleWatch({ publicKey: item.publicKey, name: node?.name ?? item.savedName })} testId={`button-unwatch-${item.publicKey}`} />
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {node ? <StatusPill status={node.status} /> : missing ? <StatusPill status={null} missing /> : null}
                          {node && <RoleTag role={node.role} />}
                          {node?.regions.map((r) => (
                            <span key={r} className="mono rounded-sm border border-input px-1.5 text-[11px] font-bold">{r}</span>
                          ))}
                        </div>
                        <dl className="mt-3 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
                          <Field label="CoreScope last heard">{node ? relTime(node.effectiveLastHeard) : "—"}</Field>
                          <Field label="Last observed locally">{snap ? relTime(snap.latest.observedAt) : "Not yet"}</Field>
                        </dl>
                        <div className="mt-3 border-t border-dashed border-input pt-2">
                          <p className="mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Since previous local check</p>
                          {!snap ? (
                            <p className="mt-1 text-sm text-muted-foreground">Waiting for first successful refresh.</p>
                          ) : diffs.length === 0 ? (
                            <p className="mt-1 text-sm">No changes detected.</p>
                          ) : (
                            <ul className="mt-1 space-y-1 text-sm" data-testid={`list-diffs-${item.publicKey}`}>
                              {diffs.map((d, i) => (
                                <li key={i} className="flex flex-wrap gap-x-2">
                                  <span className={cn("font-bold", d.kind === "baseline" ? "text-muted-foreground" : d.kind === "missing" ? "text-destructive" : "text-primary")}>{d.label}</span>
                                  {d.from !== undefined && d.kind !== "lastHeard" && (
                                    <span className="mono text-xs text-muted-foreground">{d.from} → {d.to}</span>
                                  )}
                                  {d.kind === "lastHeard" && <span className="mono text-xs text-muted-foreground">{relTime(d.to)}</span>}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {view === "all" && data && (
          <section id="panel-all" role="tabpanel" aria-labelledby="tab-all" className="mt-5">
            <h2 className="sr-only">All Nodes</h2>
            <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 mono text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>{data.counts.repeaters} repeaters</span>
              <span>{data.counts.companions} companions</span>
              <span>{data.counts.rooms} rooms</span>
              <span>{data.counts.sensors} sensors</span>
              <span>{data.counts.other} other</span>
            </div>
            <div className="grid grid-cols-1 gap-2 rounded-lg border-2 border-card-border bg-card p-3 min-[480px]:grid-cols-2 lg:grid-cols-6">
              <div className="min-[480px]:col-span-2 lg:col-span-2">
                <label htmlFor="f-search" className="mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Search</label>
                <div className="relative mt-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <input id="f-search" type="search" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} placeholder="Name, key or hash prefix" data-testid="input-search" className={cn(selectCls, "pl-8")} />
                </div>
              </div>
              {([
                ["role", "Role", [["all", "All roles"], ["repeater", "Repeater"], ["companion", "Companion"], ["room", "Room"], ["sensor", "Sensor"], ["unknown", "Unknown"]]],
                ["status", "Status", [["all", "Any status"], ["active", "Active"], ["stale", "Stale"]]],
                ["region", "Region", [["all", "All regions"], ...data.regions.map((r) => [r, r])]],
                ["hasLocation", "Location", [["all", "Any"], ["yes", "Has location"], ["no", "No location"]]],
              ] as [keyof NodeFilterState, string, string[][]][]).map(([k, label, opts]) => (
                <div key={k}>
                  <label htmlFor={`f-${k}`} className="mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{label}</label>
                  <select id={`f-${k}`} value={filters[k]} onChange={(e) => setFilters({ ...filters, [k]: e.target.value })} data-testid={`select-${k}`} className={cn(selectCls, "mt-1")}>
                    {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold" data-testid="text-result-count">{filtered.length} of {data.total} nodes</p>
              <div className="flex items-center gap-2">
                <label htmlFor="f-sort" className="text-sm font-semibold">Sort</label>
                <select id="f-sort" value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value as NodeFilterState["sort"] })} data-testid="select-sort" className={cn(selectCls, "w-auto py-1.5")}>
                  <option value="lastHeard">Last heard (newest)</option>
                  <option value="name">Name (A–Z)</option>
                  <option value="adverts">Adverts (most)</option>
                  <option value="relays24h">Relays 24h (most)</option>
                </select>
                {JSON.stringify(filters) !== JSON.stringify(DEFAULT_FILTERS) && (
                  <button type="button" onClick={() => setFilters(DEFAULT_FILTERS)} className="text-sm font-semibold underline" data-testid="button-clear-filters">Clear</button>
                )}
              </div>
            </div>
            {filtered.length === 0 ? (
              <div className="mt-4 rounded-lg border-2 border-dashed border-input p-8 text-center">
                <h3 className="text-lg font-extrabold">No nodes match these filters</h3>
                <button type="button" onClick={() => setFilters(DEFAULT_FILTERS)} className="mt-2 rounded-md bg-primary px-4 py-2 font-bold text-primary-foreground">Reset filters</button>
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-card-border overflow-hidden rounded-lg border-2 border-card-border bg-card">
                {filtered.slice(0, limit).map((n) => {
                  const watched = watchedSet.has(n.publicKey.toLowerCase());
                  return (
                    <li key={n.publicKey} className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3 sm:px-4", watched && "bg-primary/[0.06]")} data-testid={`row-node-${n.publicKey}`}>
                      <div className="min-w-0 flex-[1_1_14rem]">
                        <button type="button" onClick={() => setDetailKey(n.publicKey)} className="break-words text-left font-extrabold underline-offset-4 hover:underline">
                          {n.name || "(unnamed)"}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <StatusPill status={n.status} />
                          <RoleTag role={n.role} />
                          {n.hasLocation && <MapPin className="h-3.5 w-3.5 text-muted-foreground" aria-label="Has location" />}
                          <span className="mono text-[11px] text-muted-foreground">{n.hashPrefix}</span>
                        </div>
                      </div>
                      <dl className="grid flex-[2_1_16rem] grid-cols-3 gap-2 text-sm">
                        <div><dt className="mono text-[10px] uppercase tracking-wider text-muted-foreground">Heard</dt><dd className="font-semibold">{relTime(n.effectiveLastHeard)}</dd></div>
                        <div><dt className="mono text-[10px] uppercase tracking-wider text-muted-foreground">Adverts</dt><dd className="mono font-bold">{n.advertCount ?? "—"}</dd></div>
                        <div><dt className="mono text-[10px] uppercase tracking-wider text-muted-foreground">Relays 24h</dt><dd className="mono font-bold">{n.relayCount24h ?? "—"}</dd></div>
                      </dl>
                      <WatchButton watched={watched} name={n.name} onToggle={() => toggleWatch(n)} testId={`button-watch-${n.publicKey}`} />
                    </li>
                  );
                })}
              </ul>
            )}
            {filtered.length > limit && (
              <div className="mt-3 text-center">
                <button type="button" onClick={() => setLimit((l) => l + 120)} data-testid="button-show-more" className="rounded-md border-2 border-foreground/80 bg-card px-4 py-2 font-bold hover:bg-muted">
                  Show more ({filtered.length - limit} remaining)
                </button>
              </div>
            )}
          </section>
        )}

        {/* Data source & storage */}
        <section aria-labelledby="info-h" className="mt-10 grid gap-4 rounded-lg border-2 border-foreground bg-card p-4 sm:p-6 md:grid-cols-2">
          <h2 id="info-h" className="text-xl font-extrabold md:col-span-2">Data source &amp; local storage</h2>
          <div className="space-y-2 text-sm leading-relaxed">
            <h3 className="flex items-center gap-2 font-bold"><ExternalLink className="h-4 w-4" aria-hidden /> Where the data comes from</h3>
            <p>Node data is read from the Chicagoland Mesh CoreScope directory through a polite, read-only proxy that caches results for about 90 seconds.</p>
            {data && <p className="text-muted-foreground">{data.statusThresholdNote}</p>}
            {data && <p className="mono break-all text-xs text-muted-foreground">Upstream: {data.upstreamEndpoint}</p>}
            <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-primary underline underline-offset-4">
              Open source page <ExternalLink className="h-3.5 w-3.5" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
            </a>
          </div>
          <div className="space-y-2 text-sm leading-relaxed">
            <h3 className="flex items-center gap-2 font-bold"><HardDrive className="h-4 w-4" aria-hidden /> What stays in this browser</h3>
            <p>Your watchlist and observation history are stored in this browser's localStorage. They are not synced across devices or shared with anyone — use Export JSON to move your list.</p>
            <p>Change history starts from your first use here: each successful refresh is compared with the previous one saved locally. Clearing site data erases it.</p>
          </div>
        </section>
      </main>

      {undo && (
        <div className="fixed inset-x-2 bottom-3 z-40 mx-auto flex max-w-md flex-wrap items-center gap-3 rounded-lg bg-sidebar p-3 text-sidebar-foreground shadow-xl rise" data-testid="bar-undo">
          <p className="min-w-0 flex-1 text-sm">Removed <strong className="break-words">{undo.item.savedName}</strong></p>
          <button type="button" onClick={doUndo} data-testid="button-undo" className="rounded-md bg-sidebar-primary px-3 py-1.5 text-sm font-bold text-sidebar-primary-foreground">Undo</button>
          <button type="button" onClick={() => setUndo(null)} aria-label="Dismiss" className="rounded-md p-1.5 hover:bg-sidebar-accent"><X className="h-4 w-4" aria-hidden /></button>
        </div>
      )}

      <Dialog open={!!detailKey} onOpenChange={(o) => !o && setDetailKey(null)}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-xl overflow-y-auto border-2 border-foreground bg-card">
          <DialogHeader>
            <DialogTitle className="break-words pr-6 text-2xl font-extrabold">{detailNode?.name ?? detailItem?.savedName ?? "Node"}</DialogTitle>
            <DialogDescription className="mono break-all text-xs">{detailKey}</DialogDescription>
          </DialogHeader>
          {detailNode ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill status={detailNode.status} />
                <RoleTag role={detailNode.role} />
                {detailNode.foreign && <span className="mono text-xs font-bold">FOREIGN</span>}
              </div>
              <dl className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2">
                <Field label="Last heard">{relTime(detailNode.effectiveLastHeard)}</Field>
                <Field label="First seen">{absTime(detailNode.firstSeen)}</Field>
                <Field label="Adverts">{detailNode.advertCount ?? "—"}</Field>
                <Field label="Relays 1h / 24h">{detailNode.relayCount1h ?? "—"} / {detailNode.relayCount24h ?? "—"}</Field>
                <Field label="Last relayed">{relTime(detailNode.lastRelayed)}</Field>
                <Field label="Usefulness grade">{detailNode.usefulnessGrade ?? "—"}</Field>
                <Field label="Regions">{detailNode.regions.join(", ") || "—"}{detailNode.regionBasis ? ` (${detailNode.regionBasis})` : ""}</Field>
                <Field label="Hash">{detailNode.hashPrefix}{detailNode.hashSize ? ` · ${detailNode.hashSize}B` : ""}</Field>
                <Field label="Location">{detailNode.hasLocation && detailNode.lat !== null ? `${detailNode.lat.toFixed(4)}, ${detailNode.lon?.toFixed(4)}` : "Not shared"}</Field>
                <Field label="Battery / Temp">{detailNode.batteryMv !== null ? `${(detailNode.batteryMv / 1000).toFixed(2)} V` : "—"} / {detailNode.temperatureC !== null ? `${detailNode.temperatureC} °C` : "—"}</Field>
              </dl>
            </>
          ) : (
            <p className="text-sm">This node is not in the current upstream list{data ? "" : " (no data loaded yet)"}.</p>
          )}
          <div className="flex flex-wrap gap-2 pt-2">
            <WatchButton
              watched={!!detailKey && watchedSet.has(detailKey.toLowerCase())}
              name={detailNode?.name ?? detailItem?.savedName ?? "node"}
              onToggle={() => detailKey && toggleWatch({ publicKey: detailKey, name: detailNode?.name ?? detailItem?.savedName ?? "node" })}
              testId="button-detail-watch"
            />
          </div>
        </DialogContent>
      </Dialog>

      <ImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        existing={items}
        onApply={(payload, mode) => {
          const r = mergeWatchlists(items, payload.nodes, mode);
          setItems(r.items);
          setImportOpen(false);
          if (r.items.length) setView("watch");
          say(mode === "replace" ? `Watchlist replaced with ${r.items.length} imported nodes.` : `Imported ${r.addedCount} new nodes, skipped ${r.skippedDuplicates} duplicates.`);
        }}
      />
    </div>
  );
}

function ImportDialog({
  open,
  onOpenChange,
  existing,
  onApply,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  existing: WatchlistItem[];
  onApply: (p: WatchlistExportPayload, mode: "merge" | "replace") => void;
}) {
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [parsed, setParsed] = useState<WatchlistExportPayload | null>(null);

  useEffect(() => {
    if (!open) {
      setText("");
      setErrors([]);
      setParsed(null);
    }
  }, [open]);

  const validate = (raw: string) => {
    const r = parseAndValidateImportJson(raw);
    if (r.ok) {
      setParsed(r.data);
      setErrors([]);
    } else {
      setParsed(null);
      setErrors(r.errors);
    }
  };

  const keys = new Set(existing.map((i) => i.publicKey.toLowerCase()));
  const dup = parsed ? parsed.nodes.filter((n) => keys.has(n.publicKey.toLowerCase())).length : 0;
  const fresh = parsed ? parsed.nodes.length - dup : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-xl overflow-y-auto border-2 border-foreground bg-card">
        <DialogHeader>
          <DialogTitle className="text-2xl font-extrabold">Import watchlist</DialogTitle>
          <DialogDescription>Upload a JSON file exported from this app, or paste its contents. Nothing changes until you confirm.</DialogDescription>
        </DialogHeader>
        <div>
          <label htmlFor="import-file" className="text-sm font-bold">JSON file</label>
          <input
            id="import-file"
            type="file"
            accept="application/json,.json"
            data-testid="input-import-file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const t = await f.text();
              setText(t);
              validate(t);
            }}
            className="mt-1 block w-full text-sm file:mr-3 file:rounded-md file:border-2 file:border-foreground file:bg-muted file:px-3 file:py-1.5 file:font-semibold"
          />
        </div>
        <div>
          <label htmlFor="import-text" className="text-sm font-bold">Or paste JSON</label>
          <textarea
            id="import-text"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setParsed(null);
              setErrors([]);
            }}
            rows={6}
            data-testid="input-import-text"
            className="mono mt-1 w-full rounded-md border-2 border-input bg-background p-2 text-xs"
            placeholder='{"schemaVersion": 1, "nodes": [...]}'
          />
          <button type="button" onClick={() => validate(text)} data-testid="button-validate" className="mt-2 rounded-md border-2 border-foreground/80 px-3 py-1.5 text-sm font-bold hover:bg-muted">Validate</button>
        </div>
        {errors.length > 0 && (
          <div role="alert" className="rounded-md border-2 border-destructive bg-destructive/10 p-3 text-sm" data-testid="text-import-errors">
            <p className="font-bold text-destructive">This file can't be imported:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {errors.slice(0, 8).map((e, i) => <li key={i}>{e}</li>)}
              {errors.length > 8 && <li>…and {errors.length - 8} more</li>}
            </ul>
          </div>
        )}
        {parsed && (
          <div className="rounded-md border-2 border-accent bg-accent/10 p-3 text-sm" data-testid="text-import-preview">
            <p className="font-bold">Valid file · {parsed.nodes.length} node{parsed.nodes.length === 1 ? "" : "s"}</p>
            {existing.length > 0 && <p>{fresh} new · {dup} already on your watchlist</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {existing.length > 0 ? (
                <>
                  <button type="button" onClick={() => onApply(parsed, "merge")} data-testid="button-merge" className="rounded-md bg-primary px-3 py-1.5 font-bold text-primary-foreground">Merge with existing</button>
                  <button type="button" onClick={() => onApply(parsed, "replace")} data-testid="button-replace" className="rounded-md border-2 border-destructive px-3 py-1.5 font-bold text-destructive hover:bg-destructive/10">Replace existing ({existing.length})</button>
                </>
              ) : (
                <button type="button" onClick={() => onApply(parsed, "merge")} data-testid="button-import-confirm" className="rounded-md bg-primary px-3 py-1.5 font-bold text-primary-foreground">Import {parsed.nodes.length} nodes</button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
