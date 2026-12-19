import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MapContainer, Polygon, TileLayer, useMapEvents, CircleMarker } from "react-leaflet";
import { Camera, CheckCircle2, CloudOff, MapPin, RefreshCw, Play } from "lucide-react";
import { toast } from "sonner";
import "leaflet/dist/leaflet.css";
import { api } from "../lib/api.js";
import { flushOfflineQueue, getOfflineQueue, queueOfflineJobClose } from "../lib/offlineQueue.js";
import { Badge, Button, Card } from "../components/ui.jsx";

// Leaflet click listener that collects polygon corners for field measurement.
function MapClicker({ onAdd }) {
  useMapEvents({ click: (e) => onAdd([e.latlng.lat, e.latlng.lng]) });
  return null;
}

// Estimates acres locally so operators see area even when offline.
function localAcres(pts) {
  if (pts.length < 3) return 0;
  const meanLat = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const mLat = 111132.92 - 559.82 * Math.cos((2 * meanLat * Math.PI) / 180);
  const mLng = 111412.84 * Math.cos((meanLat * Math.PI) / 180);
  const xy = pts.map(([lat, lng]) => [lng * mLng, lat * mLat]);
  let a = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    a += x1 * y2 - x2 * y1;
  }
  return +(Math.abs(a) / 2 / 4046.8564224).toFixed(2);
}

// Mobile-first operator PWA flow with big 48px+ touch targets, Leaflet map, camera, OTP, and IndexedDB offline sync.
export default function OperatorPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: jobs = [] } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs });
  const [selected, setSelected] = useState(null);
  const [step, setStep] = useState(1);
  const [startMeter, setStartMeter] = useState("150");
  const [endMeter, setEndMeter] = useState("152.5");
  const [pts, setPts] = useState([]);
  const [diesel, setDiesel] = useState("11");
  const [otp, setOtp] = useState("123456");
  const [photoBase64, setPhotoBase64] = useState(null);
  const [offlineCount, setOfflineCount] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);

  const refreshOffline = async () => setOfflineCount((await getOfflineQueue()).length);

  useEffect(() => {
    refreshOffline();
    const onUp = async () => {
      setOnline(true);
      const r = await flushOfflineQueue();
      if (r.synced > 0) toast.success(`Synced ${r.synced} offline job(s)!`);
      refreshOffline();
      qc.invalidateQueries({ queryKey: ["jobs"] });
    };
    const onDown = () => setOnline(false);
    window.addEventListener("online", onUp);
    window.addEventListener("offline", onDown);
    return () => { window.removeEventListener("online", onUp); window.removeEventListener("offline", onDown); };
  }, [qc]);

  // Starts the job meter reading when arriving at the farm.
  const handleStart = async (j) => {
    try {
      await api.startJob(j.id, Number(startMeter || j.start_meter || 0));
      toast.success(`Started ${j.machine_code}`);
      qc.invalidateQueries({ queryKey: ["jobs"] });
      setSelected(j);
      setStep(2);
    } catch (e) { toast.error(e.message); }
  };

  // Closes online or queues safely into IndexedDB if offline or unreachable.
  const handleClose = async () => {
    const acres = localAcres(pts) || selected.planned_acres || 2.5;
    const area_geojson = pts.length >= 3 ? { type: "Polygon", coordinates: [[...pts, pts[0]].map(([lat, lng]) => [lng, lat])] } : null;
    const payload = {
      client_uuid: crypto.randomUUID(),
      end_meter: Number(endMeter),
      acres_done: acres,
      diesel_litres: Number(diesel),
      otp,
      area_geojson,
      photo_base64: photoBase64,
    };
    if (!navigator.onLine) {
      await queueOfflineJobClose(selected.id, payload);
      await refreshOffline();
      toast.info("Offline: job saved locally and will auto-sync when online.");
      setSelected(null);
      return;
    }
    try {
      const res = await api.closeJob(selected.id, payload);
      toast.success(res.anomaly?.flagged ? `Closed (ML Flag: ${res.anomaly.reason})` : "Job verified & signed!");
      qc.invalidateQueries({ queryKey: ["jobs"] });
      setSelected(null);
      setStep(1);
      setPts([]);
    } catch {
      await queueOfflineJobClose(selected.id, payload);
      await refreshOffline();
      toast.info("Network unreachable — queued safely in IndexedDB.");
      setSelected(null);
    }
  };

  const openJobs = jobs.filter((j) => ["pending", "started"].includes(j.status));

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">{t("operator")}</h1>
        <Badge tone={online ? "green" : "red"}>{online ? "Online" : "Offline"}</Badge>
      </div>

      {(!online || offlineCount > 0) && (
        <div className="flex items-center justify-between rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
          <span className="flex items-center gap-2"><CloudOff className="h-4 w-4" /> {offlineCount} {t("offlineSync")}</span>
          <Button size="sm" variant="amber" onClick={async () => { const r = await flushOfflineQueue(); toast.success(`Synced ${r.synced}`); refreshOffline(); qc.invalidateQueries({ queryKey: ["jobs"] }); }}>
            <RefreshCw className="h-3.5 w-3.5" /> Sync
          </Button>
        </div>
      )}

      {!selected ? (
        <div className="space-y-3">
          {openJobs.length === 0 && <Card><p className="text-sm text-[var(--text-muted)]">No open jobs. Assign bookings in Queue first.</p></Card>}
          {openJobs.map((j) => (
            <Card key={j.id} className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-semibold text-base">{j.farmer_name}</div>
                  <div className="text-xs text-[var(--text-muted)]">{j.village_name} · {j.machine_code} · {j.planned_acres} ac</div>
                </div>
                <Badge tone={j.status === "started" ? "amber" : "neutral"}>{j.status}</Badge>
              </div>
              {j.status === "pending" ? (
                <div className="flex gap-2">
                  <input type="number" value={startMeter} onChange={(e) => setStartMeter(e.target.value)} className="surface w-28 px-3 py-2 text-sm" placeholder="Meter" />
                  <Button size="lg" className="flex-1" onClick={() => handleStart(j)}><Play className="h-4 w-4" /> Start Job</Button>
                </div>
              ) : (
                <Button size="lg" variant="amber" className="w-full" onClick={() => { setSelected(j); setEndMeter(String(Number(j.start_meter || 0) + 2.5)); setStep(2); }}>
                  Continue &amp; Close Job
                </Button>
              )}
            </Card>
          ))}
        </div>
      ) : (
        <Card className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-semibold">Step {step}/4 — {selected.farmer_name}</h2>
            <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>Exit</Button>
          </div>
          <div className="flex gap-1.5">
            {[1, 2, 3, 4].map((s) => <div key={s} className={`h-1.5 flex-1 rounded-full ${s <= step ? "bg-brand-700 dark:bg-emerald-500" : "bg-slate-200 dark:bg-slate-800"}`} />)}
          </div>

          {step === 2 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1 font-semibold"><MapPin className="h-3.5 w-3.5" /> Tap field corners ({localAcres(pts)} ac)</span>
                <div className="flex gap-2">
                  <button className="underline" onClick={() => setPts([[22.7196, 75.8577], [22.7196, 75.8588], [22.7207, 75.8588], [22.7207, 75.8577]])}>Demo plot</button>
                  <button className="underline" onClick={() => setPts([])}>Clear</button>
                </div>
              </div>
              <div className="h-56 overflow-hidden rounded-xl border border-[var(--border)]">
                <MapContainer center={[22.7196, 75.8577]} zoom={15} style={{ height: "100%", width: "100%" }}>
                  <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                  <MapClicker onAdd={(p) => setPts((prev) => [...prev, p])} />
                  {pts.map((p, i) => <CircleMarker key={i} center={p} radius={5} pathOptions={{ color: "#0f3d2e" }} />)}
                  {pts.length >= 3 && <Polygon positions={pts} pathOptions={{ color: "#0f3d2e", fillColor: "#22c55e", fillOpacity: 0.25 }} />}
                </MapContainer>
              </div>
              <Button size="lg" className="w-full" onClick={() => setStep(3)}>Next: Photo &amp; Diesel</Button>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold">End Hour Meter (started at {selected.start_meter})</label>
                <input type="number" step="0.1" value={endMeter} onChange={(e) => setEndMeter(e.target.value)} className="surface w-full px-3 py-3 text-base" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Diesel Used (litres)</label>
                <input type="number" step="0.5" value={diesel} onChange={(e) => setDiesel(e.target.value)} className="surface w-full px-3 py-3 text-base" />
              </div>
              <label className="surface-muted flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-semibold">
                <Camera className="h-5 w-5" /> {photoBase64 ? "Photo captured ✓" : "Capture Field Photo"}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const r = new FileReader();
                    r.onload = () => setPhotoBase64(String(r.result || ""));
                    r.readAsDataURL(f);
                  }}
                />
              </label>
              <Button size="lg" className="w-full" onClick={() => setStep(4)}>Next: Farmer OTP</Button>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-3">
              <div className="surface-muted p-3 text-xs space-y-1">
                <div><strong>Acres:</strong> {localAcres(pts) || selected.planned_acres} ac</div>
                <div><strong>Hours:</strong> {(Number(endMeter) - Number(selected.start_meter || 0)).toFixed(2)} hr</div>
                <div><strong>Diesel:</strong> {diesel} L</div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Farmer Confirmation OTP (dev: 123456)</label>
                <input value={otp} onChange={(e) => setOtp(e.target.value)} maxLength={6} className="surface w-full px-3 py-3 text-center text-2xl font-bold tracking-widest" />
              </div>
              <Button size="lg" className="w-full" onClick={handleClose}><CheckCircle2 className="h-5 w-5" /> Sign, Hash &amp; Close Job</Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
