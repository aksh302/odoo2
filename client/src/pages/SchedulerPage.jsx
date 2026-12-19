import { useQuery } from "@tanstack/react-query";
import { CalendarRange } from "lucide-react";
import { api } from "../lib/api.js";
import { Badge, Card, EmptyState, Skeleton } from "../components/ui.jsx";

// Gantt-style machine timeline showing non-overlapping GiST-enforced assignments.
export default function SchedulerPage() {
  const { data, isLoading } = useQuery({ queryKey: ["timeline"], queryFn: api.timeline });

  if (isLoading || !data) return <Skeleton className="h-80" />;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-bold">Scheduler Timeline</h1>
        <p className="text-xs text-[var(--text-muted)]">Machine rows backed by PostgreSQL <code>EXCLUDE USING gist</code> — zero overlaps possible.</p>
      </div>

      <Card>
        {data.assignments.length === 0 ? (
          <EmptyState icon={CalendarRange} title="No scheduled slots yet" subtitle="Open Bookings & Queue and click Run Scheduler to fill the timeline." />
        ) : (
          <div className="space-y-3">
            {data.machines.map((m) => {
              const items = data.assignments.filter((a) => a.machine_id === m.id);
              return (
                <div key={m.id} className="grid grid-cols-1 gap-2 border-b border-[var(--border)] pb-3 md:grid-cols-12 md:items-center">
                  <div className="md:col-span-3">
                    <div className="font-semibold text-sm">{m.code} <Badge tone={m.status === "broken" ? "red" : "green"}>{m.status}</Badge></div>
                    <div className="text-xs text-[var(--text-muted)]">{m.type}</div>
                  </div>
                  <div className="md:col-span-9 flex flex-wrap gap-2">
                    {items.length === 0 ? (
                      <span className="text-xs italic text-[var(--text-muted)]">Idle / Available</span>
                    ) : (
                      items.map((a) => (
                        <div key={a.id} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs dark:border-emerald-800 dark:bg-emerald-950/50">
                          <div className="font-semibold text-brand-700 dark:text-emerald-300">{a.farmer_name} · {a.village_name}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {new Date(a.start_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}–{new Date(a.end_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {a.operator_name} ({a.travel_minutes}m)
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
