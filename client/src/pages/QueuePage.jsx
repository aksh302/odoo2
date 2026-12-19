import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CloudRain, Mic, PhoneMissed, Plus, Play } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.js";
import { formatINR } from "../lib/format.js";
import { Badge, Button, Card, Modal, Skeleton } from "../components/ui.jsx";

// Scene 1 & 2 page: intake modals (form, voice note, missed call, group), fair queue, 100mm rain modal, demand chart.
export default function QueuePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [filter, setFilter] = useState("all");
  const [bookOpen, setBookOpen] = useState(false);
  const [rainOpen, setRainOpen] = useState(false);
  const [farmerId, setFarmerId] = useState("");
  const [machineType, setMachineType] = useState("tractor_rotavator");
  const [bigha, setBigha] = useState("4");
  const [groupName, setGroupName] = useState("");
  const [phone, setPhone] = useState("9826778899");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));

  const { data: qData, isLoading } = useQuery({ queryKey: ["queue"], queryFn: api.queue });
  const { data: farmers = [] } = useQuery({ queryKey: ["farmers"], queryFn: api.farmers });
  const { data: weather } = useQuery({ queryKey: ["weather"], queryFn: api.weatherRain });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["queue"] });
    qc.invalidateQueries({ queryKey: ["notifications"] });
  };

  const assignMut = useMutation({
    mutationFn: api.assignQueue,
    onSuccess: (r) => { toast.success(`Assigned ${r.assigned.length} bookings (${r.unassigned.length} waiting)`); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const rainMut = useMutation({
    mutationFn: () => api.rainEvent(100),
    onSuccess: (r) => { toast.success(`100mm rain: released ${r.released}, assigned ${r.assigned.length}`); setRainOpen(false); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const bookMut = useMutation({
    mutationFn: (body) => api.createBooking(body),
    onSuccess: (r) => { toast.success(r.confirmation_hi || "Booking created"); setBookOpen(false); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const missedMut = useMutation({
    mutationFn: () => api.missedCall(phone, machineType),
    onSuccess: (r) => { toast.success(`Draft created via missed call (${r.farmer_name})`); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  // Simulates uploading a voice note audio clip (Whisper TODO stub on server).
  const onVoiceUpload = async (file) => {
    if (!file) return;
    const fd = new FormData();
    fd.append("audio", file);
    fd.append("phone", phone);
    try {
      const r = await api.voiceBooking(fd);
      toast.success(`Voice draft created: "${r.transcript}"`);
      refresh();
    } catch (e) { toast.error(e.message); }
  };

  const queue = (qData?.queue || []).filter((item) => filter === "all" || item.status === filter);
  const forecastChart = [
    { rain: "0mm", bookings: 12 },
    { rain: "10mm", bookings: 21 },
    { rain: "30mm", bookings: 16 },
    { rain: "100mm", bookings: Math.round(weather?.forecast?.predicted_bookings || 11) },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">{t("queue")}</h1>
          <p className="text-xs text-[var(--text-muted)]">Ordered strictly by waiting time + group rate. Nobody can jump.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setBookOpen(true)}><Plus className="h-3.5 w-3.5" /> New Booking</Button>
          <Button size="sm" variant="outline" onClick={() => assignMut.mutate()} disabled={assignMut.isPending}>
            <Play className="h-3.5 w-3.5" /> {t("assignQueue")}
          </Button>
          <Button size="sm" variant="amber" onClick={() => setRainOpen(true)}>
            <CloudRain className="h-3.5 w-3.5" /> {t("rain100")}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Fair Queue Table */}
        <Card className="lg:col-span-2">
          <div className="mb-3 flex flex-wrap gap-2">
            {["all", "pending", "assigned", "rain_hold", "draft"].map((s) => (
              <button
                key={s}
                onClick={() => setFilter(s)}
                className={`rounded-full px-3 py-1 text-xs font-semibold capitalize transition ${
                  filter === s ? "bg-brand-700 text-white" : "surface-muted hover:opacity-80"
                }`}
              >
                {s.replace("_", " ")}
              </button>
            ))}
          </div>

          {isLoading ? <Skeleton className="h-64" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[var(--border)] text-xs uppercase text-[var(--text-muted)]">
                  <tr>
                    <th className="py-2 pr-2">#</th>
                    <th className="py-2 pr-2">Farmer / Village</th>
                    <th className="py-2 pr-2">Machine</th>
                    <th className="py-2 pr-2">Rate</th>
                    <th className="py-2 pr-2">Channel</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {queue.map((q) => (
                    <tr key={q.id}>
                      <td className="py-2.5 pr-2 font-bold">{q.position}</td>
                      <td className="py-2.5 pr-2">
                        <div className="font-semibold">{q.farmer_name}</div>
                        <div className="text-xs text-[var(--text-muted)]">{q.village_name} · {Number(q.acres).toFixed(1)} ac</div>
                      </td>
                      <td className="py-2.5 pr-2 text-xs">{q.machine_type}{q.machine_code ? ` (${q.machine_code})` : ""}</td>
                      <td className="py-2.5 pr-2 text-xs font-semibold">{formatINR(q.effective_rate)}</td>
                      <td className="py-2.5 pr-2"><Badge tone="neutral">{q.channel}</Badge></td>
                      <td className="py-2.5">
                        <Badge tone={q.status === "assigned" ? "green" : q.status === "rain_hold" ? "amber" : "neutral"}>
                          {q.status}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* Demand Forecast + Quick Channels */}
        <div className="space-y-4">
          <Card>
            <h2 className="mb-2 font-display text-base font-semibold">Rain Demand Forecast</h2>
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={forecastChart}>
                  <XAxis dataKey="rain" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="bookings" fill="#15543d" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card className="space-y-3">
            <h2 className="font-display text-base font-semibold">Missed-Call / Voice Intake</h2>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} className="surface w-full px-3 py-2 text-sm" placeholder="Farmer phone" />
            <Button variant="outline" size="sm" className="w-full" onClick={() => missedMut.mutate()}>
              <PhoneMissed className="h-4 w-4" /> Simulate Missed Call
            </Button>
            <label className="surface-muted flex cursor-pointer items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold hover:opacity-90">
              <Mic className="h-4 w-4 text-harvest-600" /> Upload Voice Note (Stub)
              <input type="file" accept="audio/*" className="hidden" onChange={(e) => onVoiceUpload(e.target.files?.[0])} />
            </label>
          </Card>
        </div>
      </div>

      {/* Booking Modal */}
      <Modal open={bookOpen} onOpenChange={setBookOpen} title="Create Booking (Bigha → Acres)">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            bookMut.mutate({
              farmer_id: farmerId || farmers[0]?.id,
              machine_type: machineType,
              bigha: Number(bigha),
              needed_date: date,
              group_name: groupName || undefined,
            });
          }}
        >
          <div>
            <label className="mb-1 block text-xs font-semibold">Farmer</label>
            <select value={farmerId || farmers[0]?.id || ""} onChange={(e) => setFarmerId(e.target.value)} className="surface w-full px-3 py-2 text-sm">
              {farmers.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.village_name})</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold">Machine</label>
              <select value={machineType} onChange={(e) => setMachineType(e.target.value)} className="surface w-full px-3 py-2 text-sm">
                <option value="tractor_rotavator">Tractor+Rotavator</option>
                <option value="seed_drill">Seed Drill</option>
                <option value="combine_harvester">Combine Harvester</option>
                <option value="straw_reaper">Straw Reaper</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Bigha (×0.62 acres)</label>
              <input type="number" step="0.5" value={bigha} onChange={(e) => setBigha(e.target.value)} className="surface w-full px-3 py-2 text-sm" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold">Date</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="surface w-full px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Group / Sangh (optional)</label>
              <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Sanwer Sangh" className="surface w-full px-3 py-2 text-sm" />
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={bookMut.isPending}>Submit &amp; Send Hindi Confirmation</Button>
        </form>
      </Modal>

      {/* Rain Confirmation Modal */}
      <Modal open={rainOpen} onOpenChange={setRainOpen} title="Simulate 100 mm Monsoon Rain?">
        <p className="text-sm text-[var(--text-muted)]">
          This releases all <code>rain_hold</code> bookings, logs an ML demand forecast decision, creates a Hindi alert notification, and re-runs the fair-queue scheduler protected by Postgres GiST exclusion constraints.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setRainOpen(false)}>Cancel</Button>
          <Button variant="amber" onClick={() => rainMut.mutate()} disabled={rainMut.isPending}>Confirm 100 mm Rain</Button>
        </div>
      </Modal>
    </div>
  );
}
