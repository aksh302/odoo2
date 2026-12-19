import { Router } from "express";
import turfArea from "@turf/area";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { maskPhone, requireRole } from "./auth.js";

const SQM_PER_ACRE = 4046.8564224;

// Computes acres from a GeoJSON Polygon using @turf/area without needing PostGIS.
export function geojsonToAcres(geojson) {
  if (!geojson || geojson.type !== "Polygon") return 0;
  return +(turfArea(geojson) / SQM_PER_ACRE).toFixed(3);
}

// Looks up the district bigha-to-acre conversion factor (defaults to 0.62).
export async function getDistrictFactor(district = "Indore") {
  const { rows } = await query("SELECT bigha_to_acre::float AS f FROM district_conversion WHERE district = $1", [district]);
  return rows[0]?.f ?? 0.62;
}

export const farmersRouter = Router();

// Lists all villages with GPS coordinates and district conversion info.
farmersRouter.get("/villages", async (_req, res) => {
  const { rows } = await query(
    `SELECT v.*, COALESCE(d.bigha_to_acre, 0.62)::float AS bigha_to_acre
     FROM villages v LEFT JOIN district_conversion d ON d.district = v.district
     ORDER BY v.name ASC`
  );
  res.json(rows);
});

// Converts local bigha input to acres using the per-district factor table.
farmersRouter.get("/convert/bigha", async (req, res) => {
  const bigha = Number(req.query.bigha || 0);
  const district = String(req.query.district || "Indore");
  const factor = await getDistrictFactor(district);
  res.json({ district, bigha, bigha_to_acre: factor, acres: +(bigha * factor).toFixed(3) });
});

// Lists farmers with saved fields and masks phone numbers for non-owner/non-staff views.
farmersRouter.get("/farmers", async (req, res) => {
  const role = req.user?.role || "staff";
  const { rows } = await query(
    `SELECT f.*, v.name AS village_name, g.name AS group_name, g.agreed_rate
     FROM farmers f
     JOIN villages v ON v.id = f.village_id
     LEFT JOIN groups g ON g.id = f.group_id
     ORDER BY f.name ASC`
  );
  const flds = await query("SELECT id, farmer_id, name, geojson, acres::float, crop FROM fields");
  const byFarmer = new Map();
  for (const fld of flds.rows) {
    if (!byFarmer.has(fld.farmer_id)) byFarmer.set(fld.farmer_id, []);
    byFarmer.get(fld.farmer_id).push(fld);
  }
  res.json(
    rows.map((f) => ({
      ...f,
      phone: maskPhone(f.phone, role),
      fields: byFarmer.get(f.id) || [],
    }))
  );
});

// Updates a farmer's bank-sharing consent flag for Farm Credit Passport privacy.
farmersRouter.patch("/farmers/:id/consent", async (req, res) => {
  const parsed = z.object({ consent: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const { rows } = await query(
    `UPDATE farmers SET consent = $1, consent_updated_at = now() WHERE id = $2 RETURNING id, name, consent, consent_updated_at`,
    [parsed.data.consent, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: "Farmer not found" });
  res.json(rows[0]);
});

// Creates a saved farmer field storing area in acres computed from GeoJSON or bigha.
farmersRouter.post("/farmers/:id/fields", requireRole("owner", "staff", "operator", "farmer"), async (req, res) => {
  const schema = z.object({
    name: z.string().min(1).default("Plot"),
    crop: z.string().default("soybean"),
    geojson: z.any().optional(),
    bigha: z.number().positive().optional(),
    acres: z.number().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const f = (await query("SELECT village_id, district FROM farmers WHERE id = $1", [req.params.id])).rows[0];
  if (!f) return res.status(404).json({ error: "Farmer not found" });
  let acres = parsed.data.acres || 0;
  if (parsed.data.geojson) acres = geojsonToAcres(parsed.data.geojson);
  else if (parsed.data.bigha) acres = +(parsed.data.bigha * (await getDistrictFactor(f.district))).toFixed(3);
  if (acres <= 0) return res.status(400).json({ error: "Provide acres, bigha, or GeoJSON Polygon" });
  const { rows } = await query(
    `INSERT INTO fields(tenant_id, farmer_id, village_id, name, geojson, acres, original_bigha, crop)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [DEFAULT_TENANT_ID, req.params.id, f.village_id, parsed.data.name, parsed.data.geojson || null, acres, parsed.data.bigha || null, parsed.data.crop]
  );
  res.status(201).json(rows[0]);
});

// Lists farmer groups for sarpanch/sangh bulk bookings.
farmersRouter.get("/groups", async (_req, res) => {
  const { rows } = await query("SELECT * FROM groups ORDER BY name ASC");
  res.json(rows);
});
