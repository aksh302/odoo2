import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CloudRain, IndianRupee, Share2, Tractor, Gauge, Activity } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.js";
import { formatINR, formatIST } from "../lib/format.js";
import { Badge, Button, Card, Modal, Skeleton } from "../components/ui.jsx";

// Executive owner dashboard with KPIs, income-per-machine chart, village dues, rain forecast, and activity feed.
export default function DashboardPage() {
  const { t } = useTranslation();
  const [shareData, setShareData] = useState(null);
  const { data, isLoading } = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard });
  const { data: weather } = useQuery({ queryKey: ["weather"], queryFn: api.weatherRain });

  // Loads a PII-free read-only snapshot suitable for sharing with lenders or partners.
  const openShare = async () => {
    try {
      setShareData(await api.readonlyShare());
    } catch (e) {
      toast.error(e.message);
    }
  };

  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">{[...Array(5)].map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">{t("dashboard")}</h1>
          <p className="text-xs text-[var(--text-muted)]">{t("noGst")} · Indore Hub</p>
        </div>
        <Button variant="outline" size="sm" onClick={openShare}>
          <Share2 className="h-3.5 w-3.5" /> Read-only snapshot
        </Button>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><IndianRupee className="h-3.5 w-3.5" /> {t("totalIncome")}</div>
          <div className="mt-2 font-display text-2xl font-bold text-brand-700 dark:text-emerald-400">{formatINR(data.total_income)}</div>
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><AlertTriangle className="h-3.5 w-3.5" /> {t("totalDue")}</div>
          <div className="mt-2 font-display text-2xl font-bold text-harvest-600">{formatINR(data.total_due)}</div>
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><Gauge className="h-3.5 w-3.5" /> {t("utilisation")}</div>
          <div className="mt-2 font-display text-2xl font-bold">{data.avg_utilisation_pct}%</div>
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><Tractor className="h-3.5 w-3.5" /> {t("idleMachines")}</div>
          <div className="mt-2 font-display text-2xl font-bold">{data.idle_machines.length} <span className="text-sm font-normal text-[var(--text-muted)]">/ {data.total_machines}</span></div>
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><Activity className="h-3.5 w-3.5" /> {t("flaggedJobs")}</div>
          <div className="mt-2 font-display text-2xl font-bold text-red-600">{data.flagged_jobs}</div>
        </Card>
      </div>

      {/* Main Charts + Weather */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-base font-semibold">Income vs Cost per Machine</h2>
            <Badge tone="green">0% GST</Badge>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.income_per_machine.slice(0, 10)}>
                <XAxis dataKey="code" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v) => formatINR(v)} />
                <Bar dataKey="income" name="Income" fill="#15543d" radius={[6, 6, 0, 0]} />
                <Bar dataKey="total_cost" name="Diesel + Service" fill="#d9890b" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <div className="mb-3 flex items-center gap-2">
            <CloudRain className="h-5 w-5 text-sky-600" />
            <h2 className="font-display text-base font-semibold">Indore Rain &amp; Demand</h2>
          </div>
          <div className="surface-muted p-4">
            <div className="text-3xl font-bold">{weather?.weather?.rainfall_mm ?? "—"} mm</div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">Source: {weather?.weather?.source || "loading"}</div>
            <div className="mt-4 border-t border-[var(--border)] pt-3">
              <div className="text-xs text-[var(--text-muted)]">ML Forecasted Bookings</div>
              <div className="text-xl font-bold text-brand-700 dark:text-emerald-400">{weather?.forecast?.predicted_bookings ?? "—"}</div>
              <Badge tone="amber" className="mt-1">{weather?.forecast?.recommendation || "normal"}</Badge>
            </div>
          </div>
        </Card>
      </div>

      {/* Dues by Village + Activity Feed */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-display text-base font-semibold">Dues by Village</h2>
          <div className="divide-y divide-[var(--border)]">
            {data.dues_by_village.length === 0 && <p className="text-sm text-[var(--text-muted)]">All dues cleared.</p>}
            {data.dues_by_village.map((v) => (
              <div key={v.village || "unknown"} className="flex items-center justify-between py-2.5 text-sm">
                <span className="font-medium">{v.village || "Unknown"}</span>
                <Badge tone={v.due > 0 ? "amber" : "green"}>{formatINR(v.due)}</Badge>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 font-display text-base font-semibold">Live Audit Activity</h2>
          <div className="divide-y divide-[var(--border)]">
            {data.activity.slice(0, 7).map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                <div>
                  <span className="font-semibold">{a.action}</span>{" "}
                  <span className="text-[var(--text-muted)]">· {a.entity_type}</span>
                </div>
                <span className="text-[var(--text-muted)] shrink-0">{formatIST(a.created_at)}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal open={Boolean(shareData)} onOpenChange={() => setShareData(null)} title="Shareable Read-Only Snapshot">
        {shareData && (
          <div className="space-y-3 text-sm">
            <p className="text-xs text-[var(--text-muted)]">Public lender-safe snapshot (zero farmer phone numbers or PII).</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Verified Jobs</div><div className="text-xl font-bold">{shareData.verified_jobs}</div></div>
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Total Acres</div><div className="text-xl font-bold">{shareData.total_acres}</div></div>
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">Farmers</div><div className="text-xl font-bold">{shareData.farmers}</div></div>
              <div className="surface-muted p-3"><div className="text-xs text-[var(--text-muted)]">ML Flags</div><div className="text-xl font-bold">{shareData.flagged_jobs}</div></div>
            </div>
            <div className="text-xs text-[var(--text-muted)]">Generated: {formatIST(shareData.generated_at)}</div>
          </div>
        )}
      </Modal>
    </div>
  );
}
