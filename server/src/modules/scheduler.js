import { Router } from "express";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit } from "./audit.js";
import { emitEvent } from "./events.js";
import { predictDemand } from "./ml-client.js";

let cachedWeather = { rainfall_mm: 4.2, source: "cached_default", fetched_at: new Date().toISOString() };

// Estimates tractor road travel minutes between two villages via Haversine distance.
export function haversineMinutes(v1, v2) {
  if (!v1 || !v2 || v1.id === v2.id) return 0;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(v2.lat - v1.lat);
  const dLng = rad(v2.lng - v1.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(v1.lat)) * Math.cos(rad(v2.lat)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(a));
  return Math.max(10, Math.round((km / 22) * 60));
}

// Fetches live Indore rainfall from Open-Meteo with a cached fallback when offline.
export async function fetchIndoreRain() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=22.7196&longitude=75.8577&current=rain&timezone=Asia%2FKolkata",
      { signal: controller.signal }
    );
    if (!res.ok) throw new Error("weather error");
    const json = await res.json();
    cachedWeather = { rainfall_mm: Number(json?.current?.rain ?? 0), source: "open_meteo", fetched_at: new Date().toISOString() };
  } catch {
    // Keep cachedWeather fallback so UI never breaks offline.
  } finally {
    clearTimeout(timer);
  }
  return cachedWeather;
}

// Assigns pending bookings oldest-first; catches Postgres 23P01 exclusion conflicts and tries the next machine.
export async function runScheduler({ actor = "scheduler" } = {}) {
  const pendingRes = await query(
    `SELECT b.*, v.lat, v.lng
     FROM bookings b JOIN villages v ON v.id = b.village_id
     WHERE b.status = 'pending' AND b.rain_hold = false
     ORDER BY b.priority ASC, b.created_at ASC`
  );
  const machinesRes = await query(
    `SELECT m.*, v.lat, v.lng FROM machines m LEFT JOIN villages v ON v.id = m.village_id WHERE m.status <> 'broken'`
  );
  const opsRes = await query("SELECT * FROM operators WHERE is_active = true");
  const assigned = [];
  const unassigned = [];

  for (const bk of pendingRes.rows) {
    const targetV = { id: bk.village_id, lat: bk.lat, lng: bk.lng };
    const candidates = machinesRes.rows
      .filter((m) => m.type === bk.machine_type)
      .sort((a, b) => haversineMinutes({ id: a.village_id, lat: a.lat, lng: a.lng }, targetV) - haversineMinutes({ id: b.village_id, lat: b.lat, lng: b.lng }, targetV));
    const dateStr = typeof bk.needed_date === "string" ? bk.needed_date.slice(0, 10) : bk.needed_date.toISOString().slice(0, 10);
    const ops = opsRes.rows.filter((o) => (o.skills || []).includes(bk.machine_type) && !(o.unavailable_dates || []).includes(dateStr));
    const durationMin = Math.max(60, Math.round(Number(bk.estimated_hours || 2) * 60));
    let placed = false;

    for (let hour = 7; hour <= 17 && !placed; hour++) {
      const start = new Date(`${dateStr}T${String(hour).padStart(2, "0")}:00:00Z`);
      for (const m of candidates) {
        const travel = haversineMinutes({ id: m.village_id, lat: m.lat, lng: m.lng }, targetV);
        const end = new Date(start.getTime() + (durationMin + travel) * 60000);
        const slot = `[${start.toISOString()},${end.toISOString()})`;
        for (const op of ops) {
          try {
            const asn = (await query(
              `INSERT INTO assignments(tenant_id, booking_id, machine_id, operator_id, slot, travel_minutes, status)
               VALUES ($1,$2,$3,$4,$5::tstzrange,$6,'scheduled') RETURNING *`,
              [DEFAULT_TENANT_ID, bk.id, m.id, op.id, slot, travel]
            )).rows[0];
            await query("UPDATE bookings SET status = 'assigned' WHERE id = $1", [bk.id]);
            await query(
              `INSERT INTO jobs(tenant_id, booking_id, assignment_id, machine_id, operator_id, status, start_meter)
               VALUES ($1,$2,$3,$4,$5,'pending',$6)`,
              [DEFAULT_TENANT_ID, bk.id, asn.id, m.id, op.id, m.engine_hours]
            );
            assigned.push({ booking_id: bk.id, assignment_id: asn.id, machine_code: m.code, operator_name: op.name, travel_minutes: travel });
            placed = true;
            break;
          } catch (err) {
            if (err.code === "23P01") continue; // Postgres GiST exclusion prevented double-booking.
            throw err;
          }
        }
        if (placed) break;
      }
    }
    if (!placed) unassigned.push(bk.id);
  }
  await appendAudit(actor, "schedule_run", "scheduler", "fair_queue", { assigned: assigned.length, unassigned: unassigned.length });
  return { assigned, unassigned };
}

export const schedulerRouter = Router();

// Returns the fair queue ordered by waiting time + priority, visible to everyone.
schedulerRouter.get("/queue", async (_req, res) => {
  const { rows } = await query(
    `SELECT b.*, f.name AS farmer_name, v.name AS village_name, g.name AS group_name,
            COALESCE(b.agreed_rate, g.agreed_rate, 1000)::float AS effective_rate,
            a.id AS assignment_id, a.slot, a.travel_minutes,
            m.code AS machine_code, o.name AS operator_name
     FROM bookings b
     JOIN farmers f ON f.id = b.farmer_id
     JOIN villages v ON v.id = b.village_id
     LEFT JOIN groups g ON g.id = b.group_id
     LEFT JOIN assignments a ON a.booking_id = b.id AND a.status <> 'cancelled'
     LEFT JOIN machines m ON m.id = a.machine_id
     LEFT JOIN operators o ON o.id = a.operator_id
     WHERE b.status IN ('draft','pending','assigned','rain_hold')
     ORDER BY b.priority ASC, b.created_at ASC`
  );
  res.json({ queue: rows.map((r, i) => ({ position: i + 1, ...r })) });
});

// Returns Gantt-style timeline rows of machine assignments for the Scheduler page.
schedulerRouter.get("/scheduler/timeline", async (_req, res) => {
  const machines = (await query("SELECT id, code, name, type, status FROM machines ORDER BY code ASC")).rows;
  const assignments = (await query(
    `SELECT a.id, a.machine_id, a.booking_id, a.travel_minutes, a.status,
            lower(a.slot) AS start_at, upper(a.slot) AS end_at,
            f.name AS farmer_name, o.name AS operator_name, v.name AS village_name
     FROM assignments a
     JOIN bookings b ON b.id = a.booking_id
     JOIN farmers f ON f.id = b.farmer_id
     JOIN operators o ON o.id = a.operator_id
     JOIN villages v ON v.id = b.village_id
     WHERE a.status <> 'cancelled'
     ORDER BY lower(a.slot) ASC`
  )).rows;
  res.json({ machines, assignments });
});

// Manually triggers greedy fair-queue assignment.
schedulerRouter.post("/queue/assign", async (_req, res) => {
  res.json(await runScheduler({ actor: "manual_assign" }));
});

// Returns current Indore rainfall from Open-Meteo (or cached fallback) + ML demand forecast.
schedulerRouter.get("/weather/rain", async (_req, res) => {
  const weather = await fetchIndoreRain();
  const forecast = await predictDemand({ rainfall_mm: weather.rainfall_mm, week: 28, crop: "soybean" });
  res.json({ weather, forecast });
});

// Simulates a 100mm rain event, releases holds / re-solves assignments, and logs ML forecast.
schedulerRouter.post("/rain-event", async (req, res) => {
  const parsed = z.object({ rainfall_mm: z.number().default(100), week: z.number().int().min(1).max(52).default(28), crop: z.string().default("soybean") }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const forecast = await predictDemand(parsed.data);
  const held = await query("UPDATE bookings SET rain_hold = false, status = 'pending' WHERE status = 'rain_hold' OR rain_hold = true RETURNING id");
  await emitEvent("rain.detected", { rainfall_mm: parsed.data.rainfall_mm, released_bookings: held.rowCount, forecast });
  const scheduled = await runScheduler({ actor: "rain_event" });
  res.json({ rainfall_mm: parsed.data.rainfall_mm, released: held.rowCount, forecast, ...scheduled });
});
