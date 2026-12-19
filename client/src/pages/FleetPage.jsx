import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { api } from "../lib/api.js";
import { Badge, Button, Card, Skeleton } from "../components/ui.jsx";

// Scene 5: Fleet health, service-by-engine-hours alerts, parts reorder warnings, and Mark Broken trigger.
export default function FleetPage() {
  const qc = useQueryClient();
  const { data: machines = [], isLoading } = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const { data: parts = [] } = useQuery({ queryKey: ["parts"], queryFn: api.parts });

  const statusMut = useMutation({
    mutationFn: ({ id, status }) => api.setMachineStatus(id, status),
    onSuccess: (m) => {
      toast.success(m.status === "broken" ? `${m.code} marked broken — worker notifying farmers & re-solving queue!` : `${m.code} set to ${m.status}`);
      qc.invalidateQueries({ queryKey: ["machines"] });
      qc.invalidateQueries({ queryKey: ["queue"] });
    },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading) return <Skeleton className="h-72" />;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold">Fleet &amp; Spare Parts</h1>
        <p className="text-xs text-[var(--text-muted)]">Service-due flags from engine hours and low-stock reorder alerts.</p>
      </div>

      <Card className="overflow-x-auto">
        <h2 className="mb-3 font-display text-base font-semibold">Machines ({machines.length})</h2>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[var(--border)] text-xs uppercase text-[var(--text-muted)]">
            <tr><th className="py-2">Code</th><th className="py-2">Type</th><th className="py-2">Engine Hrs</th><th className="py-2">Status</th><th className="py-2">Action</th></tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {machines.map((m) => (
              <tr key={m.id}>
                <td className="py-2.5 font-semibold">{m.code}</td>
                <td className="py-2.5 text-xs">{m.type}</td>
                <td className="py-2.5 text-xs">
                  {Number(m.engine_hours).toFixed(0)} / {Number(m.service_due_hours).toFixed(0)} hr{" "}
                  {m.service_due && <Badge tone="amber"><AlertTriangle className="h-3 w-3" /> Service due</Badge>}
                </td>
                <td className="py-2.5"><Badge tone={m.status === "broken" ? "red" : "green"}>{m.status}</Badge></td>
                <td className="py-2.5">
                  {m.status !== "broken" ? (
                    <Button size="sm" variant="danger" onClick={() => statusMut.mutate({ id: m.id, status: "broken" })}>Mark broken</Button>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => statusMut.mutate({ id: m.id, status: "available" })}><CheckCircle2 className="h-3.5 w-3.5" /> Restore</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card>
        <h2 className="mb-3 font-display text-base font-semibold">Spare Parts Inventory</h2>
        <div className="grid gap-3 md:grid-cols-3">
          {parts.map((p) => (
            <div key={p.id} className="surface-muted flex items-center justify-between p-3">
              <div>
                <div className="font-semibold text-sm">{p.name}</div>
                <div className="text-xs text-[var(--text-muted)]">Stock: {p.stock} · Reorder at {p.reorder_level}</div>
              </div>
              <Badge tone={p.low_stock ? "red" : "green"}>{p.low_stock ? "Low Stock" : "OK"}</Badge>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
