import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ShieldCheck, Sprout } from "lucide-react";
import { api, saveSession } from "../lib/api.js";
import { Button, Card } from "../components/ui.jsx";

const DEMO_USERS = [
  { label: "Owner", phone: "9000000001", role: "owner" },
  { label: "Staff", phone: "9000000002", role: "staff" },
  { label: "Mechanic", phone: "9000000003", role: "mechanic" },
  { label: "Bank Verifier", phone: "9000000004", role: "bank" },
  { label: "Operator", phone: "9755002000", role: "operator" },
  { label: "Farmer", phone: "9826001000", role: "farmer" },
];

// OTP login page with one-click demo role shortcuts for hackathon judges.
export default function LoginPage() {
  const navigate = useNavigate();
  const [phone, setPhone] = useState("9000000001");
  const [otp, setOtp] = useState("123456");
  const [role, setRole] = useState("owner");
  const [loading, setLoading] = useState(false);

  // Verifies dev OTP 123456, stores JWT + user, and routes to the role's primary view.
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const data = await api.verifyOtp(phone, otp, role);
      saveSession(data);
      toast.success(`Welcome, ${data.user.name} (${data.user.role})`);
      navigate(data.user.role === "operator" ? "/operator" : data.user.role === "bank" ? "/passport" : "/");
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-br from-brand-700 via-brand-800 to-[#071912] p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center text-white">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-400/20 text-emerald-300">
            <Sprout className="h-7 w-7" />
          </div>
          <h1 className="font-display text-3xl font-bold">Dharti OS</h1>
          <p className="mt-1 text-sm text-emerald-100/85">Turn every tractor hour into proof a bank will trust.</p>
        </div>

        <Card className="p-6">
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Phone Number</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} className="surface w-full px-3 py-2.5 text-sm" placeholder="9000000001" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">OTP (Dev mock: 123456)</label>
              <input value={otp} onChange={(e) => setOtp(e.target.value)} className="surface w-full px-3 py-2.5 text-sm tracking-widest" maxLength={6} required />
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={loading}>
              <ShieldCheck className="h-4 w-4" /> {loading ? "Signing in..." : "Sign in with OTP"}
            </Button>
          </form>

          <div className="mt-5 border-t border-[var(--border)] pt-4">
            <div className="mb-2 text-xs font-semibold text-[var(--text-muted)]">Quick demo roles (OTP: 123456)</div>
            <div className="grid grid-cols-3 gap-2">
              {DEMO_USERS.map((u) => (
                <button
                  key={u.role}
                  type="button"
                  onClick={() => { setPhone(u.phone); setRole(u.role); setOtp("123456"); }}
                  className={`rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${
                    phone === u.phone ? "border-brand-700 bg-brand-50 text-brand-700 dark:bg-emerald-900/40 dark:text-emerald-200" : "border-[var(--border)] hover:bg-[var(--surface-muted)]"
                  }`}
                >
                  {u.label}
                </button>
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
