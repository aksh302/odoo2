import crypto from "node:crypto";

const GENESIS = "0".repeat(64);
// Generate a fresh ECDSA keypair at server startup using Node's built-in crypto only.
const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PUBLIC_KEY_PEM = publicKey.export({ type: "spki", format: "pem" });

// Builds deterministic JSON so identical job data always hashes to the exact same value.
export function canonicalJson(obj) {
  const sorted = Object.keys(obj).sort().reduce((acc, k) => ({ ...acc, [k]: obj[k] }), {});
  return JSON.stringify(sorted);
}

// Computes a SHA-256 hex digest for hashing job records and chaining them together.
export function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

// Selects only the immutable job facts that must break the hash if edited later.
export function jobHashPayload(job) {
  return {
    id: job.id,
    booking_id: job.booking_id,
    start_meter: Number(job.start_meter),
    end_meter: Number(job.end_meter),
    acres_done: Number(job.acres_done),
    diesel_litres: Number(job.diesel_litres),
    photo_name: job.photo_name || "",
    farmer_confirmed: Boolean(job.farmer_confirmed),
    prev_hash: job.prev_hash || GENESIS,
  };
}

// Signs a record hash with ECDSA so we can prove the server key sealed the record.
export function signHash(hashHex) {
  return crypto.sign("sha256", Buffer.from(hashHex, "utf8"), privateKey).toString("hex");
}

// Verifies an ECDSA signature hex string against our server public key.
export function verifySignature(hashHex, signatureHex) {
  if (!signatureHex) return false;
  try {
    return crypto.verify("sha256", Buffer.from(hashHex, "utf8"), publicKey, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}

// Seals a closed job with prev_hash, SHA-256 record_hash, and ECDSA signature.
export function sealJob(job, prevHash) {
  const linked = { ...job, prev_hash: prevHash || GENESIS };
  const record_hash = sha256(canonicalJson(jobHashPayload(linked)));
  const signature = signHash(record_hash);
  return { ...linked, record_hash, signature };
}

// Walks every sealed job in order to detect any edited field, broken link, or bad signature.
export function verifyChain(jobs) {
  const sealed = jobs.filter((j) => j.record_hash);
  let expectedPrev = GENESIS;
  for (const job of sealed) {
    if (job.prev_hash !== expectedPrev) {
      return { valid: false, checked: sealed.length, broken_id: job.id, reason: `prev_hash mismatch at ${job.id}`, public_key: PUBLIC_KEY_PEM };
    }
    const recomputed = sha256(canonicalJson(jobHashPayload(job)));
    if (recomputed !== job.record_hash) {
      return { valid: false, checked: sealed.length, broken_id: job.id, reason: `record_hash mismatch at ${job.id} (data tampered)`, public_key: PUBLIC_KEY_PEM };
    }
    if (!verifySignature(job.record_hash, job.signature)) {
      return { valid: false, checked: sealed.length, broken_id: job.id, reason: `signature invalid at ${job.id}`, public_key: PUBLIC_KEY_PEM };
    }
    expectedPrev = job.record_hash;
  }
  return { valid: true, checked: sealed.length, broken_id: null, reason: null, head_hash: expectedPrev, public_key: PUBLIC_KEY_PEM };
}
