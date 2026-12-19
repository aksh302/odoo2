import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Award, CheckCircle2, Lock, Search } from "lucide-react";
import { api } from "../lib/api.js";
import { formatINR, shortHash } from "../lib/format.js";
import { Badge, Button, Card } from "../components/ui.jsx";

// Public bank-facing verifier page (/verify/passport) requiring farmer consent before displaying proof.
export default function VerifyPassportPage() {
  const [params] = useSearchParams();
  const [farmerId, setFarmerId] = useState(params.get("farmerId") || "");
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  // Calls GET /verify/passport/:farmerId and surfaces either green proof or consent denial.
  const verify = async (id = farmerId) => {
    if (!id) return;
    setError(null);
    setResult(null);
    try {
      setResult(await api.verifyPassport(id.trim()));
    } catch (e) {
      setError(e.message);
    }
  };

  useEffect(() => {
    const id = params.get("farmerId");
    if (id) { setFarmerId(id); verify(id); }
  }, [params]);

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="text-center">
        <h1 className="font-display text-2xl font-bold">Bank Passport Verifier</h1>
        <p className="text-xs text-[var(--text-muted)]">Enter a Farmer ID or scan a Farm Credit Passport QR code.</p>
      </div>

      <Card>
        <div className="flex gap-2">
          <input value={farmerId} onChange={(e) => setFarmerId(e.target.value)} placeholder="Farmer UUID" className="surface flex-1 px-3 py-2 text-sm font-mono" />
          <Button onClick={() => verify()}><Search className="h-4 w-4" /> Verify</Button>
        </div>
      </Card>

      {error && (
        <Card className="border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40">
          <div className="flex items-center gap-3 text-amber-900 dark:text-amber-200">
            <Lock className="h-6 w-6 shrink-0" />
            <div>
              <div className="font-bold">Access Blocked</div>
              <div className="text-xs">{error}</div>
            </div>
          </div>
        </Card>
      )}

      {result && (
        <Card className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl bg-emerald-600 p-4 text-white">
            <CheckCircle2 className="h-8 w-8 shrink-0" />
            <div>
              <div className="font-bold text-lg">VERIFIED CREDIT PASSPORT — {result.tier.toUpperCase()}</div>
              <div className="text-xs opacity-90">{result.farmer_name} · {result.village} · Consent verified</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Verified Jobs</div><div className="text-xl font-bold">{result.verified_jobs}</div></div>
            <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">On-Time Rate</div><div className="text-xl font-bold">{result.on_time_rate}%</div></div>
            <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Dues Cleared</div><div className="text-xl font-bold">{result.dues_clear_rate}%</div></div>
            <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Outstanding Due</div><div className="text-xl font-bold">{formatINR(result.outstanding_due)}</div></div>
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1 font-semibold"><Award className="h-4 w-4 text-harvest-600" /> Score: {result.score}/100</span>
            <Badge tone={result.on_chain_anchored ? "green" : "neutral"}>
              {result.on_chain_anchored ? "On-chain anchored ✓" : "Not anchored (local signed)"}
            </Badge>
          </div>
          {result.credential && (
            <div className="surface-muted p-2.5 text-[11px] font-mono">Hash: {shortHash(result.credential.payload_hash, 16)}</div>
          )}
        </Card>
      )}
    </div>
  );
}
