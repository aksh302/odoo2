import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Wrench } from "lucide-react";
import { api } from "../lib/api.js";
import { formatDateIN, formatINR } from "../lib/format.js";
import { Badge, Button, Card, Skeleton } from "../components/ui.jsx";

// Scene 4: Small tools checkout/checkin board with condition photos, Rs300/late day, and Rs1000 deposit deduction.
export default function ToolsPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["tools"], queryFn: api.toolsBoard });
  const { data: farmers = [] } = useQuery({ queryKey: ["farmers"], queryFn: api.farmers });
  const [farmerId, setFarmerId] = useState("");
  const [damage, setDamage] = useState({});

  const checkoutMut = useMutation({
    mutationFn: ({ id }) => {
      const fd = new FormData();
      fd.append("farmer_id", farmerId || farmers[0]?.id);
      fd.append("days", "1");
      return api.checkoutTool(id, fd);
    },
    onSuccess: () => { toast.success("Tool checked out (₹1,000 deposit held)"); qc.invalidateQueries({ queryKey: ["tools"] }); },
    onError: (e) => toast.error(e.message),
  });

  const checkinMut = useMutation({
    mutationFn: ({ id, dmg }) => {
      const fd = new FormData();
      fd.append("condition_in", dmg > 0 ? "damaged" : "ok");
      fd.append("damage_charge", String(dmg));
      return api.checkinTool(id, fd);
    },
    onSuccess: (r) => { toast.success(`Returned: late ${formatINR(r.late_fee)}, damage ${formatINR(r.damage_charge)}, refund ${formatINR(r.deposit_refund)}`); qc.invalidateQueries({ queryKey: ["tools"] }); },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading || !data) return <Skeleton className="h-72" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-bold">Tools Board</h1>
          <p className="text-xs text-[var(--text-muted)]">₹300/day · ₹1,000 refundable deposit · ₹300 per late day.</p>
        </div>
        <select value={farmerId || farmers[0]?.id || ""} onChange={(e) => setFarmerId(e.target.value)} className="surface px-3 py-2 text-sm">
          {farmers.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </div>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {data.tools.map((t) => (
          <Card key={t.id} className="space-y-3">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center gap-1.5 font-semibold"><Wrench className="h-4 w-4 text-brand-700 dark:text-emerald-400" /> {t.code} · {t.name}</div>
                <div className="text-xs text-[var(--text-muted)]">Deposit {formatINR(t.deposit)} · {formatINR(t.daily_rate)}/day</div>
              </div>
              <Badge tone={t.late_days > 0 ? "red" : t.status === "damaged" ? "red" : t.status === "loaned" ? "amber" : "green"}>
                {t.late_days > 0 ? `LATE ${t.late_days}d` : t.status}
              </Badge>
            </div>

            {t.borrower_name && (
              <div className="surface-muted p-2.5 text-xs">
                <div><strong>Holder:</strong> {t.borrower_name} ({t.borrower_village})</div>
                <div><strong>Due:</strong> {formatDateIN(t.due_at)}</div>
              </div>
            )}

            {t.status === "available" ? (
              <Button size="sm" className="w-full" onClick={() => checkoutMut.mutate({ id: t.id })}>Checkout (1 day)</Button>
            ) : t.loan_id ? (
              <div className="flex gap-2">
                <input
                  type="number"
                  placeholder="Damage ₹"
                  value={damage[t.id] || ""}
                  onChange={(e) => setDamage((p) => ({ ...p, [t.id]: e.target.value }))}
                  className="surface w-24 px-2 py-1 text-xs"
                />
                <Button size="sm" variant="amber" className="flex-1" onClick={() => checkinMut.mutate({ id: t.id, dmg: Number(damage[t.id] || 0) })}>
                  Check-in
                </Button>
              </div>
            ) : null}
          </Card>
        ))}
      </div>
    </div>
  );
}
