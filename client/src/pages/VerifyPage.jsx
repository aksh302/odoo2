import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, ShieldCheck, Layers } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.js";
import { formatIST, shortHash } from "../lib/format.js";
import { Badge, Button, Card } from "../components/ui.jsx";

// Trust verification page with animated GREEN/RED audit chain status, daily Merkle roots, and audit timeline.
export default function VerifyPage() {
  const qc = useQueryClient();
  const [result, setResult] = useState(null);
  const { data: logs = [] } = useQuery({ queryKey: ["auditLog"], queryFn: api.auditLog });
  const { data: anchors = [] } = useQuery({ queryKey: ["anchors"], queryFn: api.anchors });

  const verifyMut = useMutation({
    mutationFn: api.verifyAudit,
    onSuccess: (r) => { setResult(r); toast[r.valid ? "success" : "error"](r.valid ? "Audit chain intact!" : `Tamper detected at row #${r.broken_at_id}`); },
    onError: (e) => toast.error(e.message),
  });

  const merkleMut = useMutation({
    mutationFn: api.anchorMerkle,
    onSuccess: (r) => { toast.success(`Merkle root saved (${r.leaf_count} leaves, ${r.status})`); qc.invalidateQueries({ queryKey: ["anchors"] }); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-bold">Audit Chain &amp; Tamper Verify</h1>
          <p className="text-xs text-[var(--text-muted)]">Append-only SHA-256 hash chain locked to INSERT-only Postgres role.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => merkleMut.mutate()} disabled={merkleMut.isPending}>
            <Layers className="h-4 w-4" /> Batch Merkle Root
          </Button>
          <Button onClick={() => verifyMut.mutate()} disabled={verifyMut.isPending}>
            <ShieldCheck className="h-4 w-4" /> Verify Audit Chain
          </Button>
        </div>
      </div>

      {result && (
        <div
          className={`flex flex-col items-center justify-center rounded-2xl p-8 text-center text-white shadow-lg transition-all duration-300 ${
            result.valid ? "bg-emerald-600" : "bg-red-600 animate-pulse"
          }`}
        >
          {result.valid ? <ShieldCheck className="mb-2 h-14 w-14" /> : <ShieldAlert className="mb-2 h-14 w-14" />}
          <div className="font-display text-2xl font-bold">
            {result.valid ? "CHAIN INTACT — VERIFIED GREEN" : "TAMPER DETECTED — RED ALERT"}
          </div>
          <div className="mt-2 text-sm opacity-90">
            Checked {result.checked} records{result.broken_at_id ? ` · First broken row #${result.broken_at_id}` : ""}
          </div>
          {result.reason && <div className="mt-2 font-mono text-xs">{result.reason}</div>}
          {result.head_hash && <div className="mt-2 font-mono text-xs opacity-80">Head: {shortHash(result.head_hash, 14)}</div>}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2 overflow-x-auto">
          <h2 className="mb-3 font-display text-base font-semibold">Recent Audit Log</h2>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] uppercase text-[var(--text-muted)]">
              <tr><th className="py-2">ID</th><th className="py-2">Action</th><th className="py-2">Actor</th><th className="py-2">Hash</th><th className="py-2">Time</th></tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {logs.slice(0, 15).map((l) => (
                <tr key={l.id}>
                  <td className="py-2 font-mono">#{l.id}</td>
                  <td className="py-2 font-semibold">{l.action}</td>
                  <td className="py-2 text-[var(--text-muted)]">{l.actor}</td>
                  <td className="py-2 font-mono">{shortHash(l.hash, 8)}</td>
                  <td className="py-2 text-[var(--text-muted)]">{formatIST(l.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card>
          <h2 className="mb-3 font-display text-base font-semibold">Merkle Anchors</h2>
          <div className="space-y-2 text-xs">
            {anchors.length === 0 && <p className="text-[var(--text-muted)]">Click "Batch Merkle Root" to snapshot job + ML hashes.</p>}
            {anchors.map((a) => (
              <div key={a.id} className="surface-muted p-2.5 space-y-1">
                <div className="flex justify-between"><span className="font-semibold">{a.leaf_count} leaves</span><Badge tone={a.tx_hash ? "green" : "neutral"}>{a.status}</Badge></div>
                <div className="font-mono">{shortHash(a.merkle_root, 10)}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
