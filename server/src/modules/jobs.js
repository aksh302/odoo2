import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit, canonicalJson, jobCanonicalPayload, sha256, signFarmerOtp, signWithOperatorKey } from "./audit.js";
import { anchorJobHash } from "./chain-client.js";
import { emitEvent } from "./events.js";
import { geojsonToAcres } from "./farmers.js";
import { checkAnomaly } from "./ml-client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.resolve(__dirname, "../../uploads");
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const MOCK_OTP = process.env.DEV_MOCK_OTP || "123456";
const GENESIS = "0".repeat(64);

export const jobsRouter = Router();

// Lists jobs with farmer, machine, operator, and verification summary.
jobsRouter.get("/jobs", async (_req, res) => {
  const { rows } = await query(
    `SELECT j.*, m.code AS machine_code, m.name AS machine_name, m.type AS machine_type, m.rate::float, m.rate_unit,
            o.name AS operator_name, f.name AS farmer_name, v.name AS village_name, b.acres::float AS planned_acres
     FROM jobs j
     JOIN machines m ON m.id = j.machine_id
     JOIN operators o ON o.id = j.operator_id
     JOIN bookings b ON b.id = j.booking_id
     JOIN farmers f ON f.id = b.farmer_id
     JOIN villages v ON v.id = b.village_id
     ORDER BY j.created_at DESC`
  );
  res.json(rows);
});

// Records job start meter and timestamp when the operator reaches the field.
jobsRouter.post("/jobs/:id/start", async (req, res) => {
  const parsed = z.object({ start_meter: z.number().nonnegative() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const { rows } = await query(
    `UPDATE jobs SET start_meter = $1, started_at = now(), status = 'started' WHERE id = $2 RETURNING *`,
    [parsed.data.start_meter, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: "Job not found" });
  await query("UPDATE bookings SET status = 'in_progress' WHERE id = $1", [rows[0].booking_id]);
  await appendAudit(req.user?.phone || "operator", "job_started", "job", rows[0].id, { start_meter: parsed.data.start_meter });
  res.json(rows[0]);
});

// Closes a job idempotently (client_uuid), runs ML anomaly check, signs, hashes, anchors, and emits job.closed.
jobsRouter.post("/jobs/:id/close", upload.single("photo"), async (req, res) => {
  const clientUuid = req.body.client_uuid || null;
  if (clientUuid) {
    const dup = await query("SELECT * FROM jobs WHERE client_uuid = $1", [clientUuid]);
    if (dup.rows[0]) return res.json({ job: dup.rows[0], idempotent_replay: true });
  }

  const otp = String(req.body.otp || "");
  if (otp !== MOCK_OTP) return res.status(400).json({ error: "Invalid farmer OTP (use 123456)" });
  const endMeter = Number(req.body.end_meter);
  const diesel = Number(req.body.diesel_litres || 0);
  if (Number.isNaN(endMeter) || diesel < 0) return res.status(400).json({ error: "Invalid end_meter or diesel_litres" });

  const jobRes = await query(
    `SELECT j.*, o.enc_private_key, m.type AS machine_type, m.rate::float, m.rate_unit, m.name AS machine_name,
            b.farmer_id, b.village_id, b.crop, b.acres::float AS planned_acres, b.agreed_rate::float
     FROM jobs j
     JOIN operators o ON o.id = j.operator_id
     JOIN machines m ON m.id = j.machine_id
     JOIN bookings b ON b.id = j.booking_id
     WHERE j.id = $1`,
    [req.params.id]
  );
  if (!jobRes.rows[0]) return res.status(404).json({ error: "Job not found" });
  const job = jobRes.rows[0];
  const startMeter = Number(job.start_meter ?? 0);
  if (endMeter < startMeter) return res.status(400).json({ error: "end_meter cannot be less than start_meter" });

  // Parse GeoJSON polygon if provided and compute acres with @turf/area.
  let areaGeojson = null;
  if (req.body.area_geojson) {
    areaGeojson = typeof req.body.area_geojson === "string" ? JSON.parse(req.body.area_geojson) : req.body.area_geojson;
  }
  const acresDone = areaGeojson ? geojsonToAcres(areaGeojson) : Number(req.body.acres_done || job.planned_acres || 2);

  // Store photo locally and record only its SHA-256 fingerprint.
  fs.mkdirSync(uploadDir, { recursive: true });
  const photoBytes = req.file?.buffer || (req.body.photo_base64 ? Buffer.from(String(req.body.photo_base64).split(",").pop(), "base64") : Buffer.from(`mock-photo-${job.id}`));
  const photoSha = sha256(photoBytes);
  const photoPath = `job_${job.id}_${photoSha.slice(0, 12)}.jpg`;
  fs.writeFileSync(path.join(uploadDir, photoPath), photoBytes);

  const meterDelta = +(endMeter - startMeter).toFixed(2);
  const anomaly = await checkAnomaly({ job_id: job.id, hours: meterDelta || 1, acres: acresDone, diesel_litres: diesel, meter_delta: meterDelta });

  // Chain to previous closed job's hash, compute SHA-256, sign with operator's AES-decrypted key.
  const prevRes = await query("SELECT record_hash FROM jobs WHERE record_hash IS NOT NULL ORDER BY closed_at DESC, created_at DESC LIMIT 1");
  const prevHash = prevRes.rows[0]?.record_hash || GENESIS;
  const candidate = {
    id: job.id,
    booking_id: job.booking_id,
    start_meter: startMeter,
    end_meter: endMeter,
    acres_done: acresDone,
    diesel_litres: diesel,
    photo_sha256: photoSha,
    farmer_confirmed: true,
    prev_hash: prevHash,
  };
  const recordHash = sha256(canonicalJson(jobCanonicalPayload(candidate)));
  const operatorSig = signWithOperatorKey(recordHash, job.enc_private_key);
  const farmerHmac = signFarmerOtp(job.id, otp);
  const chain = await anchorJobHash(recordHash);
  const complianceNote = job.machine_type === "combine_harvester" ? "Straw reaper offer triggered to protect Kisan Samman Nidhi / MSP eligibility (no stubble burning)." : null;

  const updated = (await query(
    `UPDATE jobs SET client_uuid=$1, status=$2, start_meter=$3, end_meter=$4, closed_at=now(),
       area_geojson=$5, acres_done=$6, diesel_litres=$7, photo_sha256=$8, photo_path=$9,
       farmer_confirmed=true, farmer_otp_hmac=$10, operator_sig=$11, record_hash=$12,
       prev_hash=$13, tx_hash=$14, flagged=$15, flag_reason=$16, compliance_note=$17
     WHERE id=$18 RETURNING *`,
    [
      clientUuid, anomaly.flagged ? "flagged" : "verified", startMeter, endMeter,
      areaGeojson, acresDone, diesel, photoSha, photoPath,
      farmerHmac, operatorSig, recordHash, prevHash, chain.tx_hash,
      Boolean(anomaly.flagged), anomaly.flagged ? anomaly.reason : null, complianceNote, job.id,
    ]
  )).rows[0];

  await query("UPDATE machines SET engine_hours = GREATEST(engine_hours, $1) WHERE id = $2", [endMeter, job.machine_id]);
  await query("UPDATE bookings SET status = 'completed' WHERE id = $1", [job.booking_id]);
  await query("UPDATE assignments SET status = 'completed' WHERE id = $1", [job.assignment_id]);
  if (diesel > 0) {
    await query("INSERT INTO diesel_fills(tenant_id, machine_id, job_id, litres, cost) VALUES ($1,$2,$3,$4,$5)", [DEFAULT_TENANT_ID, job.machine_id, job.id, diesel, +(diesel * 96).toFixed(2)]);
  }

  await appendAudit(req.user?.phone || "operator", "job_closed", "job", job.id, { record_hash: recordHash, tx_hash: chain.tx_hash, flagged: Boolean(anomaly.flagged), reason: anomaly.reason });
  await emitEvent("job.closed", {
    job_id: job.id,
    booking_id: job.booking_id,
    farmer_id: job.farmer_id,
    village_id: job.village_id,
    machine_type: job.machine_type,
    machine_name: job.machine_name,
    rate: job.agreed_rate || job.rate,
    rate_unit: job.rate_unit,
    acres_done: acresDone,
    hours: meterDelta,
    crop: job.crop,
    record_hash: recordHash,
  });

  res.json({ job: updated, anomaly, chain });
});

// Dev-only tamper route so judges can watch /verify/audit turn RED in real time.
jobsRouter.post("/dev/tamper/:id", async (req, res) => {
  const { rows } = await query("UPDATE jobs SET diesel_litres = COALESCE(diesel_litres, 10) + 15 WHERE id = $1 RETURNING id, diesel_litres", [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: "Job not found" });
  res.json({ tampered: true, ...rows[0] });
});
