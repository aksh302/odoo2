import { DEFAULT_TENANT_ID, query } from "../db.js";
import { canonicalJson, sha256 } from "./audit.js";

const ML_URL = process.env.ML_SERVICE_URL || "http://127.0.0.1:8001";
const ML_TIMEOUT_MS = Number(process.env.ML_TIMEOUT_MS || 2000);

// Calls the Python FastAPI ML service with a strict 2-second timeout so slow ML never blocks jobs.
async function postMl(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ML_TIMEOUT_MS);
  try {
    const res = await fetch(`${ML_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`ML HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Logs every ML decision (service or fallback) with its inputs hash into ml_decisions.
async function logDecision({ job_id = null, model, model_version, inputs, output, source }) {
  const inputs_hash = sha256(canonicalJson(inputs));
  await query(
    `INSERT INTO ml_decisions(tenant_id, job_id, model, model_version, inputs_hash, output, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [DEFAULT_TENANT_ID, job_id, model, model_version, inputs_hash, output, source]
  );
  return { ...output, inputs_hash, source, model_version };
}

// Runs anomaly detection via FastAPI ML service, falling back cleanly to the 2x fleet-average rule.
export async function checkAnomaly({ job_id = null, hours, acres, diesel_litres, meter_delta }) {
  const inputs = { hours: +hours, acres: +acres, diesel_litres: +diesel_litres, meter_delta: +meter_delta };
  try {
    const out = await postMl("/predict/anomaly", inputs);
    return await logDecision({ job_id, model: "isolation_forest_anomaly", model_version: out.model_version || "1.0.0", inputs, output: out, source: "ml_service" });
  } catch {
    // Fallback: compare against fleet average diesel/acre and hours/acre (>2x flags fraud).
    const avgRes = await query(
      `SELECT
         COALESCE(AVG(diesel_litres / NULLIF(acres_done, 0)), 3.8)::float AS avg_diesel,
         COALESCE(AVG((end_meter - start_meter) / NULLIF(acres_done, 0)), 0.8)::float AS avg_hours
       FROM jobs WHERE status IN ('closed','verified','flagged') AND acres_done > 0`
    );
    const avgDiesel = avgRes.rows[0].avg_diesel;
    const avgHours = avgRes.rows[0].avg_hours;
    const safeAcres = Math.max(0.1, acres);
    const dieselRatio = diesel_litres / (safeAcres * avgDiesel);
    const hoursRatio = meter_delta / (safeAcres * avgHours);
    const reasons = [];
    if (dieselRatio > 2.0) reasons.push(`diesel ${dieselRatio.toFixed(1)}x expected for this acreage`);
    if (hoursRatio > 2.0) reasons.push(`hours ${hoursRatio.toFixed(1)}x expected for this acreage`);
    const output = {
      flagged: reasons.length > 0,
      reason: reasons.length ? reasons.join("; ") : "within normal operating bounds",
      contributions: { diesel_ratio: +dieselRatio.toFixed(2), hours_ratio: +hoursRatio.toFixed(2) },
    };
    return await logDecision({ job_id, model: "fallback_2x_fleet_avg", model_version: "fallback-1", inputs, output, source: "fallback" });
  }
}

// Forecasts booking demand after rainfall via FastAPI ML service, with seasonal heuristic fallback.
export async function predictDemand({ rainfall_mm, week, crop = "soybean" }) {
  const inputs = { rainfall_mm: +rainfall_mm, week: +week, crop };
  try {
    const out = await postMl("/predict/demand", inputs);
    return await logDecision({ model: "gbr_demand_forecast", model_version: out.model_version || "1.0.0", inputs, output: out, source: "ml_service" });
  } catch {
    const base = week >= 24 && week <= 38 ? 22 : week >= 42 && week <= 48 ? 18 : 9;
    const adj = rainfall_mm >= 4 && rainfall_mm <= 20 ? 5 : rainfall_mm > 20 ? -0.25 * (rainfall_mm - 20) : 0;
    const predicted = Math.max(2, +(base + adj).toFixed(1));
    const output = {
      predicted_bookings: predicted,
      recommendation: rainfall_mm >= 15 ? "hold_harvest_promote_sowing" : "normal_schedule",
    };
    return await logDecision({ model: "fallback_rain_demand", model_version: "fallback-1", inputs, output, source: "fallback" });
  }
}
