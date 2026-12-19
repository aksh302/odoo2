import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.js";
import { shortHash } from "../lib/format.js";
import { Badge, Button, Card, Modal, Skeleton } from "../components/ui.jsx";

// Jobs directory with dispute-proof verification card (hash, signature, tx anchor, green/red badge).
export default function JobsPage() {
  const { data: jobs = [], isLoading } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs });
  const [verified, setVerified] = useState(null);

  // Calls GET /verify/job/:id to recompute canonical hash and validate operator signature.
  const inspect = async (id) => {
    try {
      setVerified(await api.verifyJob(id));
    } catch (e) {
      toast.error(e.message);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-bold">Jobs &amp; Cryptographic Proof</h1>
        <p className="text-xs text-[var(--text-muted)]">Every closed job is hashed (SHA-256), signed (secp256k1), and ML-checked for fuel anomalies.</p>
      </div>

      {isLoading ? <Skeleton className="h-72" /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {jobs.map((j) => (
            <Card key={j.id} className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold">{j.farmer_name} · <span className="text-xs text-[var(--text-muted)]">{j.village_name}</span></div>
                  <div className="text-xs text-[var(--text-muted)]">{j.machine_code} · Op: {j.operator_name}</div>
                </div>
                <Badge tone={j.flagged ? "red" : j.record_hash ? "green" : "neutral"}>{j.status}</Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="surface-muted p-2"><div className="text-[var(--text-muted)]">Meters</div><div className="font-semibold">{j.start_meter ?? "—"} → {j.end_meter ?? "—"}</div></div>
                <div className="surface-muted p-2"><div className="text-[var(--text-muted)]">Acres</div><div className="font-semibold">{j.acres_done ?? j.planned_acres}</div></div>
                <div className="surface-muted p-2"><div className="text-[var(--text-muted)]">Diesel</div><div className="font-semibold">{j.diesel_litres ?? "—"} L</div></div>
              </div>
              {j.flag_reason && <div className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-800 dark:bg-red-950/40 dark:text-red-300">ML Alert: {j.flag_reason}</div>}
              {j.record_hash && (
                <div className="flex items-center justify-between pt-1 text-xs">
                  <span className="font-mono text-[var(--text-muted)]">#{shortHash(j.record_hash)}</span>
                  <Button size="sm" variant="outline" onClick={() => inspect(j.id)}>
                    <ShieldCheck className="h-3.5 w-3.5" /> Verify Proof
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <Modal open={Boolean(verified)} onOpenChange={() => setVerified(null)} title="Verified Job Proof Card">
        {verified && (
          <div className="space-y-3 text-sm">
            <div className={`flex items-center gap-3 rounded-xl p-4 text-white ${verified.valid ? "bg-emerald-600" : "bg-red-600"}`}>
              {verified.valid ? <CheckCircle2 className="h-7 w-7" /> : <ShieldAlert className="h-7 w-7" />}
              <div>
                <div className="font-bold">{verified.valid ? "DISPUTE-PROOF VERIFIED" : "TAMPER DETECTED"}</div>
                <div className="text-xs opacity-90">DB Hash: {String(verified.db_hash_match)} · Signature: {String(verified.signature_valid)}</div>
              </div>
            </div>
            <div className="surface-muted p-3 text-xs space-y-1">
              <div><strong>Stored SHA-256:</strong> <span className="font-mono break-all">{verified.stored_hash}</span></div>
              <div><strong>Recomputed:</strong> <span className="font-mono break-all">{verified.recomputed_hash}</span></div>
              <div><strong>On-Chain Status:</strong> {verified.chain_verification?.status} {verified.tx_hash ? `(${shortHash(verified.tx_hash)})` : "(not anchored)"}</div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
