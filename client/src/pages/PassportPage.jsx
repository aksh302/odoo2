import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { Award, ShieldCheck, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.js";
import { formatINR, shortHash } from "../lib/format.js";
import { Badge, Button, Card, Skeleton } from "../components/ui.jsx";

// Farmer Farm Credit Passport page with Bronze/Silver/Gold progress bar, bank consent toggle, signed credential, and QR.
export default function PassportPage() {
  const qc = useQueryClient();
  const { data: farmers = [] } = useQuery({ queryKey: ["farmers"], queryFn: api.farmers });
  const [selectedId, setSelectedId] = useState("");
  const farmerId = selectedId || farmers[0]?.id;

  const { data, isLoading } = useQuery({
    queryKey: ["passport", farmerId],
    queryFn: () => api.passport(farmerId),
    enabled: Boolean(farmerId),
  });

  const consentMut = useMutation({
    mutationFn: (consent) => api.setConsent(farmerId, consent),
    onSuccess: (r) => { toast.success(r.consent ? "Consent granted — bank verifier can now read this passport." : "Consent revoked — passport is now private."); qc.invalidateQueries({ queryKey: ["passport", farmerId] }); qc.invalidateQueries({ queryKey: ["farmers"] }); },
    onError: (e) => toast.error(e.message),
  });

  const issueMut = useMutation({
    mutationFn: () => api.issuePassport(farmerId),
    onSuccess: (c) => { toast.success(`Signed ${c.tier} credential issued!`); qc.invalidateQueries({ queryKey: ["passport", farmerId] }); },
    onError: (e) => toast.error(e.message),
  });

  const stats = data?.stats;
  const verifyUrl = `${window.location.origin}/verify/passport?farmerId=${farmerId || ""}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-bold">Farm Credit Passport</h1>
          <p className="text-xs text-[var(--text-muted)]">Verified tractor hours + paid dues + on-time tool returns → bank-trusted tier.</p>
        </div>
        <div className="flex gap-2">
          <select value={farmerId || ""} onChange={(e) => setSelectedId(e.target.value)} className="surface px-3 py-2 text-sm">
            {farmers.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.trust_tier})</option>)}
          </select>
          <Link to={`/verify/passport?farmerId=${farmerId || ""}`} className="surface inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold">
            <ExternalLink className="h-3.5 w-3.5" /> Bank View
          </Link>
        </div>
      </div>

      {isLoading || !stats ? <Skeleton className="h-72" /> : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <div className="font-display text-xl font-bold">{stats.farmer_name}</div>
                <div className="text-xs text-[var(--text-muted)]">{stats.village} · ID: <span className="font-mono">{stats.farmer_id}</span></div>
              </div>
              <Badge tone={stats.tier === "Gold" ? "amber" : stats.tier === "Silver" ? "blue" : "neutral"} className="text-sm px-3 py-1">
                <Award className="h-4 w-4" /> {stats.tier} Tier
              </Badge>
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs font-semibold">
                <span>Credit Readiness Score</span>
                <span>{stats.score} / 100</span>
              </div>
              <div className="h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div className="h-full rounded-full bg-gradient-to-r from-brand-700 to-harvest-500 transition-all" style={{ width: `${stats.score}%` }} />
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-[var(--text-muted)]"><span>Bronze (0)</span><span>Silver (45)</span><span>Gold (75)</span></div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-sm">
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Verified Jobs</div><div className="text-lg font-bold">{stats.verified_jobs}</div></div>
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">On-Time Rate</div><div className="text-lg font-bold">{stats.on_time_rate}%</div></div>
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Dues Cleared</div><div className="text-lg font-bold">{stats.dues_clear_rate}%</div></div>
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Outstanding</div><div className="text-lg font-bold">{formatINR(stats.outstanding_due)}</div></div>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={stats.consent} onChange={(e) => consentMut.mutate(e.target.checked)} className="h-4 w-4 accent-emerald-700" />
                Share with bank (Farmer Consent)
              </label>
              <Button size="sm" onClick={() => issueMut.mutate()} disabled={issueMut.isPending}>
                <ShieldCheck className="h-4 w-4" /> Issue Signed Credential
              </Button>
            </div>

            {data.credential && (
              <div className="surface-muted p-3 text-xs space-y-1">
                <div><strong>Payload Hash:</strong> <span className="font-mono">{shortHash(data.credential.payload_hash, 14)}</span></div>
                <div><strong>Signature:</strong> <span className="font-mono">{shortHash(data.credential.signature, 14)}</span></div>
                <div><strong>On-Chain Tx:</strong> {data.credential.tx_hash || "not anchored"}</div>
              </div>
            )}
          </Card>

          <Card className="flex flex-col items-center justify-center text-center">
            <div className="mb-3 rounded-xl bg-white p-4 shadow-inner">
              <QRCodeSVG value={verifyUrl} size={160} />
            </div>
            <div className="text-sm font-semibold">Scan to Verify as Bank</div>
            <p className="mt-1 text-xs text-[var(--text-muted)]">Consent must be toggled ON before banks can view any farmer record.</p>
          </Card>
        </div>
      )}
    </div>
  );
}
