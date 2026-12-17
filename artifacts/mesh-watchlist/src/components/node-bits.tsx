import type { MeshNode } from "@workspace/api-client-react";
import { Star, StarOff } from "lucide-react";
import { formatDistanceToNowStrict } from "date-fns";
import { cn } from "@/lib/utils";

export function relTime(iso: string | null | undefined): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";
  return `${formatDistanceToNowStrict(new Date(t))} ago`;
}

export function absTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function StatusPill({ status, missing }: { status: MeshNode["status"] | null; missing?: boolean }) {
  if (missing)
    return (
      <span className="inline-flex items-center gap-1.5 rounded-sm border border-destructive/40 bg-destructive/10 px-2 py-0.5 mono text-[11px] font-bold uppercase tracking-wider text-destructive">
        <span aria-hidden className="h-2 w-2 rounded-full bg-destructive" />
        Missing
      </span>
    );
  const active = status === "active";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 mono text-[11px] font-bold uppercase tracking-wider",
        active
          ? "border-green-700 bg-green-600 text-white shadow-[0_0_0_1px_rgba(34,197,94,0.25)]"
          : "border-[hsl(32_70%_40%/.45)] bg-[hsl(38_90%_60%/.18)] text-[hsl(28_80%_28%)]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-2.5 w-2.5 rounded-full",
          active
            ? "bg-green-300 shadow-[0_0_8px_rgba(134,239,172,0.95)] pulse-dot"
            : "bg-[hsl(32_80%_42%)]",
        )}
      />
      {active ? "Active" : "Stale"}
    </span>
  );
}

export function RoleTag({ role }: { role: string | null }) {
  return (
    <span className="inline-flex items-center rounded-sm bg-foreground px-1.5 py-0.5 mono text-[10.5px] font-bold uppercase tracking-wider text-background">
      {role ?? "unknown"}
    </span>
  );
}

export function WatchButton({
  watched,
  name,
  onToggle,
  compact,
  testId,
}: {
  watched: boolean;
  name: string;
  onToggle: () => void;
  compact?: boolean;
  testId?: string;
}) {
  const Icon = watched ? StarOff : Star;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      aria-pressed={watched}
      aria-label={watched ? `Remove ${name} from watchlist` : `Add ${name} to watchlist`}
      data-testid={testId}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border-2 px-2.5 py-1.5 text-sm font-semibold transition-colors",
        watched
          ? "border-foreground/80 bg-card text-foreground hover:bg-muted"
          : "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
      )}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {!compact && <span>{watched ? "Unwatch" : "Watch"}</span>}
    </button>
  );
}
