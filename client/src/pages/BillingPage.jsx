import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.js";
import { formatDateIN, formatINR } from "../lib/format.js";
import { Badge, Button, Card, Modal, Skeleton } from "../components/ui.jsx";

// Scene 6: 0%-GST invoices, cash/UPI/deferred payment entry, CSV export, EMI schedule, and 40% SMAM subsidy.
export default function BillingPage() {
  const qc = useQueryClient();
  const { data: invoices = [], isLoading } = useQuery({ queryKey: ["invoices"], queryFn: api.invoices });
  const { data: fin } = useQuery({ queryKey: ["finance"], queryFn: api.finance });
  const { data: opPay } = useQuery({ queryKey: ["opPay"], queryFn: api.operatorPay });
  const [paying, setPaying] = useState(null);
  const [mode, setMode] = useState("upi");
  const [amount, setAmount] = useState("");

  const payMut = useMutation({
    mutationFn: (body) => api.addPayment(body),
    onSuccess: (r) => { toast.success(`Payment saved (${r.invoice_status})`); setPaying(null); qc.invalidateQueries({ queryKey: ["invoices"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading) return <Skeleton className="h-72" />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-bold">Billing, Payments &amp; Finance</h1>
          <p className="text-xs text-[var(--text-muted)]">Agricultural machine hire carries 0% GST.</p>
        </div>
        <a href={`${api.baseUrl}/billing/export.csv`} className="surface inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold hover:bg-[var(--surface-muted)]">
          <Download className="h-3.5 w-3.5" /> Export CSV
        </a>
      </div>

      <Card className="overflow-x-auto">
        <h2 className="mb-3 font-display text-base font-semibold">Invoices</h2>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[var(--border)] text-xs uppercase text-[var(--text-muted)]">
            <tr><th className="py-2">No.</th><th className="py-2">Farmer</th><th className="py-2">Total (No GST)</th><th className="py-2">Status</th><th className="py-2">Action</th></tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {invoices.map((i) => (
              <tr key={i.id}>
                <td className="py-2.5 font-mono text-xs">{i.invoice_no}</td>
                <td className="py-2.5">{i.farmer_name} <span className="text-xs text-[var(--text-muted)]">({i.village_name})</span></td>
                <td className="py-2.5 font-semibold">{formatINR(i.total)}</td>
                <td className="py-2.5"><Badge tone={i.status === "paid" ? "green" : i.status === "deferred" ? "amber" : "red"}>{i.status}</Badge></td>
                <td className="py-2.5">
                  {i.status !== "paid" && <Button size="sm" variant="outline" onClick={() => { setPaying(i); setAmount(String(Number(i.total) - Number(i.paid_amount))); }}>Record Pay</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-display text-base font-semibold">Operator Pay (hours × ₹150)</h2>
          <div className="divide-y divide-[var(--border)] text-sm">
            {(opPay?.operators || []).slice(0, 6).map((o) => (
              <div key={o.id} className="flex items-center justify-between py-2">
                <span>{o.name} <span className="text-xs text-[var(--text-muted)]">({o.hours_worked} hr)</span></span>
                <span className="font-semibold">{formatINR(o.pay_due)}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 font-display text-base font-semibold">EMIs &amp; 40% SMAM Subsidy</h2>
          <div className="space-y-2 text-sm">
            {(fin?.subsidies || []).map((s) => (
              <div key={s.id} className="surface-muted flex items-center justify-between p-3">
                <div><div className="font-semibold">{s.scheme}</div><div className="text-xs text-[var(--text-muted)]">Machine: {s.machine_code}</div></div>
                <Badge tone="amber">{formatINR(s.expected_amount)} · {s.status}</Badge>
              </div>
            ))}
            {(fin?.emis || []).map((e) => (
              <div key={e.id} className="flex items-center justify-between border-b border-[var(--border)] py-2 text-xs">
                <span>{e.lender} ({e.machine_code}) · Due {formatDateIN(e.due_date)}</span>
                <Badge tone={e.paid ? "green" : "neutral"}>{formatINR(e.amount)} {e.paid ? "Paid" : "Due"}</Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal open={Boolean(paying)} onOpenChange={() => setPaying(null)} title={`Record Payment — ${paying?.invoice_no}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); payMut.mutate({ invoice_id: paying.id, mode, amount: Number(amount) }); }}>
          <select value={mode} onChange={(e) => setMode(e.target.value)} className="surface w-full px-3 py-2 text-sm">
            <option value="upi">UPI</option>
            <option value="cash">Cash</option>
            <option value="deferred">Deferred</option>
          </select>
          <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="surface w-full px-3 py-2 text-sm" required />
          <Button type="submit" className="w-full" disabled={payMut.isPending}>Save Payment</Button>
        </form>
      </Modal>
    </div>
  );
}
