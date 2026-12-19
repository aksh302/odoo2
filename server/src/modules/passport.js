import crypto from "node:crypto";
import { Router } from "express";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit, canonicalJson, sha256 } from "./audit.js";
import { anchorPassportHash } from "./chain-client.js";

const { publicKey: ISSUER_PUB, privateKey: ISSUER_PRIV } = crypto.generateKeyPairSync("ec", { namedCurve: "secp256k1" });
const ISSUER_PUB_PEM = ISSUER_PUB.export({ type: "spki", format: "pem" });

// Computes a farmer's Farm Credit Passport metrics and trust tier (Bronze/Silver/Gold).
export async function computePassportStats(farmerId) {
  const farmer = (await query("SELECT f.*, v.name AS village_name FROM farmers f JOIN villages v ON v.id = f.village_id WHERE f.id = $1", [farmerId])).rows[0];
  if (!farmer) return null;
  const jobsRes = await query(
    `SELECT COUNT(*) FILTER (WHERE j.status IN ('closed','verified'))::int AS verified_jobs,
            COUNT(*) FILTER (WHERE j.flagged = true)::int AS flagged_jobs,
            COALESCE(SUM(j.acres_done), 0)::float AS total_acres
     FROM jobs j JOIN bookings b ON b.id = j.booking_id WHERE b.farmer_id = $1`,
    [farmerId]
  );
  const invRes = await query(
    `SELECT COUNT(*)::int AS total_invoices,
            COUNT(*) FILTER (WHERE status = 'paid')::int AS paid_invoices,
            COALESCE(SUM(total) FILTER (WHERE status <> 'paid'), 0)::float AS outstanding_due
     FROM invoices WHERE farmer_id = $1`,
    [farmerId]
  );
  const loanRes = await query(
    `SELECT COUNT(*)::int AS total_loans,
            COUNT(*) FILTER (WHERE late_fee = 0 AND returned_at IS NOT NULL)::int AS on_time_returns
     FROM tool_loans WHERE farmer_id = $1`,
    [farmerId]
  );
  const { verified_jobs, flagged_jobs, total_acres } = jobsRes.rows[0];
  const { total_invoices, paid_invoices, outstanding_due } = invRes.rows[0];
  const { total_loans, on_time_returns } = loanRes.rows[0];

  const onTimeRate = total_loans > 0 ? Math.round((on_time_returns / total_loans) * 100) : 100;
  const duesClearRate = total_invoices > 0 ? Math.round((paid_invoices / total_invoices) * 100) : 100;
  const score = Math.min(100, verified_jobs * 20 + Math.round(duesClearRate * 0.4) + Math.round(onTimeRate * 0.3) - flagged_jobs * 15);
  const tier = score >= 75 ? "Gold" : score >= 45 ? "Silver" : "Bronze";
  return {
    farmer_id: farmer.id,
    farmer_name: farmer.name,
    village: farmer.village_name,
    consent: farmer.consent,
    verified_jobs,
    flagged_jobs,
    total_acres,
    on_time_rate: onTimeRate,
    dues_clear_rate: duesClearRate,
    outstanding_due,
    score,
    tier,
  };
}

// Issues and signs a Farm Credit Passport credential (hash anchored on PassportRegistry when enabled).
export async function issueCredential(farmerId, actor = "system") {
  const stats = await computePassportStats(farmerId);
  if (!stats) return null;
  const payload = { ...stats, issued_at: new Date().toISOString(), issuer: "Dharti OS Indore" };
  const payloadHash = sha256(canonicalJson(payload));
  const signature = crypto.sign("sha256", Buffer.from(payloadHash, "utf8"), ISSUER_PRIV).toString("hex");
  const chain = await anchorPassportHash(payloadHash);
  const { rows } = await query(
    `INSERT INTO credentials(tenant_id, farmer_id, tier, payload, payload_hash, signature, tx_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [DEFAULT_TENANT_ID, farmerId, stats.tier, payload, payloadHash, signature, chain.tx_hash]
  );
  await query("UPDATE farmers SET trust_tier = $1 WHERE id = $2", [stats.tier, farmerId]);
  await appendAudit(actor, "passport_issued", "credential", rows[0].id, { farmer_id: farmerId, tier: stats.tier, payload_hash: payloadHash });
  return { ...rows[0], issuer_public_key: ISSUER_PUB_PEM, chain };
}

export const passportRouter = Router();

// Returns a farmer's own Farm Credit Passport stats and latest signed credential.
passportRouter.get("/passport/:farmerId", async (req, res) => {
  const stats = await computePassportStats(req.params.farmerId);
  if (!stats) return res.status(404).json({ error: "Farmer not found" });
  const cred = (await query("SELECT * FROM credentials WHERE farmer_id = $1 AND revoked = false ORDER BY created_at DESC LIMIT 1", [req.params.farmerId])).rows[0] || null;
  res.json({ stats, credential: cred, issuer_public_key: ISSUER_PUB_PEM });
});

// Issues a fresh signed credential for a farmer.
passportRouter.post("/passport/:farmerId/issue", async (req, res) => {
  const cred = await issueCredential(req.params.farmerId, req.user?.phone || "staff");
  if (!cred) return res.status(404).json({ error: "Farmer not found" });
  res.status(201).json(cred);
});

// Public bank verifier endpoint — strictly requires farmer consent flag before disclosing credit proof.
passportRouter.get("/verify/passport/:farmerId", async (req, res) => {
  const stats = await computePassportStats(req.params.farmerId);
  if (!stats) return res.status(404).json({ error: "Farmer not found" });
  if (!stats.consent) {
    return res.status(403).json({
      allowed: false,
      farmer_id: stats.farmer_id,
      error: "Farmer has not consented to share their Farm Credit Passport with a bank yet.",
    });
  }
  const cred = (await query("SELECT id, tier, payload_hash, signature, tx_hash, revoked, created_at FROM credentials WHERE farmer_id = $1 ORDER BY created_at DESC LIMIT 1", [req.params.farmerId])).rows[0] || null;
  res.json({
    allowed: true,
    ...stats,
    credential: cred,
    on_chain_anchored: Boolean(cred?.tx_hash),
  });
});
