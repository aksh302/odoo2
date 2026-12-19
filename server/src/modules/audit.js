import crypto from "node:crypto";
import { Router } from "express";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { verifyHashOnChain } from "./chain-client.js";

const GENESIS = "0".repeat(64);
const MASTER_KEY = Buffer.from(
  (process.env.KEY_ENCRYPTION_MASTER_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef").slice(0, 64),
  "hex"
);
const OTP_HMAC_SECRET = process.env.OTP_HMAC_SECRET || "dev-change-this-otp-hmac-secret-32-chars";

// Produces deterministic JSON so identical records always hash to the exact same fingerprint.
export function canonicalJson(obj) {
  const sortVal = (v) => {
    if (Array.isArray(v)) return v.map(sortVal);
    if (v && typeof v === "object" && !(v instanceof Date)) {
      return Object.keys(v).sort().reduce((acc, k) => ({ ...acc, [k]: sortVal(v[k]) }), {});
    }
    return v;
  };
  return JSON.stringify(sortVal(obj));
}

// Computes a SHA-256 hex digest for canonical payloads, photos, and hash links.
export function sha256(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

// Encrypts an operator's secp256k1 private key with AES-256-GCM before storing in Postgres.
export function encryptPrivateKey(privPem) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MASTER_KEY, iv);
  const enc = Buffer.concat([cipher.update(privPem, "utf8"), cipher.final()]);
  return `${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${enc.toString("hex")}`;
}

// Decrypts an operator's secp256k1 private key in memory only at signing time.
export function decryptPrivateKey(blob) {
  const [ivHex, tagHex, dataHex] = blob.split(":");
  const decipher = crypto.createDecipheriv("aes-256-gcm", MASTER_KEY, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
}

// Signs a SHA-256 record hash with the operator's decrypted secp256k1 private key.
export function signWithOperatorKey(recordHash, encPrivateKey) {
  const privPem = decryptPrivateKey(encPrivateKey);
  return crypto.sign("sha256", Buffer.from(recordHash, "utf8"), privPem).toString("hex");
}

// Verifies an operator ECDSA signature against the stored public key.
export function verifyOperatorSignature(recordHash, signatureHex, pubPem) {
  if (!signatureHex || !pubPem) return false;
  try {
    return crypto.verify("sha256", Buffer.from(recordHash, "utf8"), pubPem, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}

// Signs farmer OTP confirmation with HMAC-SHA256 bound to job ID so confirmation cannot be forged.
export function signFarmerOtp(jobId, otp) {
  return crypto.createHmac("sha256", OTP_HMAC_SECRET).update(`${jobId}:${otp}`).digest("hex");
}

// Builds the exact immutable job fields hashed into record_hash and chained via prev_hash.
export function jobCanonicalPayload(job) {
  return {
    id: job.id,
    booking_id: job.booking_id,
    start_meter: Number(job.start_meter),
    end_meter: Number(job.end_meter),
    acres_done: Number(job.acres_done),
    diesel_litres: Number(job.diesel_litres),
    photo_sha256: job.photo_sha256 || "",
    farmer_confirmed: Boolean(job.farmer_confirmed),
    prev_hash: job.prev_hash || GENESIS,
  };
}

// Computes the hash of an audit_log entry linked to the previous row's hash.
export function computeAuditHash(prevHash, actor, action, entityType, entityId, payload) {
  return sha256(canonicalJson({ prev_hash: prevHash, actor, action, entity_type: entityType, entity_id: String(entityId), payload }));
}

// Appends an immutable entry to audit_log (dharti_app has INSERT+SELECT only).
export async function appendAudit(actor, action, entityType, entityId, payload = {}, client = null) {
  const exec = client ? client.query.bind(client) : query;
  const last = await exec("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1");
  const prevHash = last.rows[0]?.hash || GENESIS;
  const hash = computeAuditHash(prevHash, actor, action, entityType, entityId, payload);
  const res = await exec(
    `INSERT INTO audit_log(tenant_id, actor, action, entity_type, entity_id, payload, prev_hash, hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [DEFAULT_TENANT_ID, actor, action, entityType, String(entityId), payload, prevHash, hash]
  );
  return res.rows[0];
}

// Walks the full audit_log chain from row 1 to report the very first tampered link.
export async function verifyAuditChain() {
  const { rows } = await query("SELECT * FROM audit_log ORDER BY id ASC");
  let expectedPrev = GENESIS;
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, checked: rows.length, broken_at_id: Number(row.id), reason: `prev_hash mismatch at row ${row.id}` };
    }
    const recomputed = computeAuditHash(row.prev_hash, row.actor, row.action, row.entity_type, row.entity_id, row.payload);
    if (row.hash !== recomputed) {
      return { valid: false, checked: rows.length, broken_at_id: Number(row.id), reason: `hash mismatch at row ${row.id} (data tampered)` };
    }
    expectedPrev = row.hash;
  }
  return { valid: true, checked: rows.length, broken_at_id: null, reason: null, head_hash: expectedPrev };
}

// Recomputes a single job's SHA-256 hash and compares it against DB, operator signature, and chain.
export async function verifyJobById(jobId) {
  const { rows } = await query(
    `SELECT j.*, o.public_key FROM jobs j JOIN operators o ON o.id = j.operator_id WHERE j.id = $1`,
    [jobId]
  );
  if (!rows[0]) return null;
  const job = rows[0];
  if (!job.record_hash) return { job_id: job.id, valid: false, reason: "Job not closed/hashed yet" };
  const recomputed = sha256(canonicalJson(jobCanonicalPayload(job)));
  const dbMatch = recomputed === job.record_hash;
  const sigMatch = verifyOperatorSignature(job.record_hash, job.operator_sig, job.public_key);
  const chain = await verifyHashOnChain(job.record_hash);
  const chainOk = !chain.checked || chain.exists === true;
  return {
    job_id: job.id,
    valid: dbMatch && sigMatch && chainOk,
    db_hash_match: dbMatch,
    signature_valid: sigMatch,
    stored_hash: job.record_hash,
    recomputed_hash: recomputed,
    tx_hash: job.tx_hash,
    chain_verification: chain,
    flagged: job.flagged,
    flag_reason: job.flag_reason,
  };
}

export const auditRouter = Router();

// Public tamper-verification endpoint returning green/red audit chain status.
auditRouter.get("/verify/audit", async (_req, res) => {
  res.json(await verifyAuditChain());
});

// Public verification endpoint for a single job hash, signature, and on-chain anchor.
auditRouter.get("/verify/job/:id", async (req, res) => {
  const result = await verifyJobById(req.params.id);
  if (!result) return res.status(404).json({ error: "Job not found" });
  res.json(result);
});

// Lists recent audit_log entries for the Audit page timeline.
auditRouter.get("/audit", async (_req, res) => {
  const { rows } = await query("SELECT id, actor, action, entity_type, entity_id, payload, prev_hash, hash, created_at FROM audit_log ORDER BY id DESC LIMIT 100");
  res.json(rows);
});
