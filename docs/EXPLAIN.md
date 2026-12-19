# Dharti OS — Plain-English Demo Guide (`EXPLAIN.md`)

---

## 1. Trust Layer (`server/src/modules/audit.js`)
1. Every closed job turns its immutable facts (meters, acres, diesel, photo SHA-256, OTP flag, previous job hash) into sorted canonical JSON and hashes it with SHA-256.
2. Each operator has their own `secp256k1` ECDSA keypair stored in Postgres; the private key is encrypted at rest with **AES-256-GCM** and decrypted only in memory when signing.
3. Farmer OTP confirmation is bound to the exact job ID using **HMAC-SHA256**, so an OTP screenshot cannot be reused on a different bill.
4. Every important event appends to `audit_log` with `prev_hash` linking to the row before it, and the app connects as `dharti_app` which has `UPDATE/DELETE/TRUNCATE` revoked on `audit_log`.
5. `GET /verify/audit` walks the chain from row 1 forward; if anyone (even a DBA) changes one field, the page flashes **RED** with the exact broken row ID.

**Likely Judge Questions:**
- **Q: Why store private keys encrypted in Postgres instead of plaintext?**
  A: Even if a database dump leaks, the AES-256-GCM blobs cannot sign jobs without `KEY_ENCRYPTION_MASTER_KEY` from the server environment.
- **Q: What if someone compromises the Node API server and runs `DELETE FROM audit_log`?**
  A: Postgres itself rejects the statement with error `42501` (permission denied) because `dharti_app` only holds `INSERT` and `SELECT`.
- **Q: What if a superuser rewrites row 10 *and* recalculates rows 10..N?**
  A: External anchors on `JobAnchor.sol` (individual hashes and daily Merkle roots) cannot be rewritten inside Postgres, so the mismatch is caught immediately.

---

## 2. Scheduler (`server/src/modules/scheduler.js`)
1. Pending bookings are served strictly in fair-queue order (`priority ASC, created_at ASC`), honouring farmer group agreed rates.
2. For each booking, the scheduler checks operator skills and `unavailable_dates`, computes village-to-village travel minutes via Haversine GPS distance, and picks the closest free machine.
3. It inserts directly into `assignments` inside Postgres; if another request grabs that slot simultaneously, Postgres returns error **`23P01`** and the loop cleanly tries the next machine/hour.
4. Rainfall comes from Open-Meteo for Indore with a cached fallback and a manual **Simulate 100 mm Rain** button that releases `rain_hold` bookings and re-solves the queue.
5. Marking a machine `broken` triggers an event that cancels upcoming slots, boosts displaced farmers to `priority = 50`, re-solves, and logs Hindi notifications.

**Likely Judge Questions:**
- **Q: How do you prove no farmer jumps the queue?**
  A: The fair queue endpoint sorts strictly by `priority` then `created_at` and is visible publicly to farmers and staff alike.
- **Q: Why Haversine instead of a paid routing API?**
  A: Zero cost, works offline, and accurate enough for rural tractor speeds (~22 km/h) around Indore.
- **Q: What happens when two staff members click "Run Scheduler" at the exact same moment?**
  A: Both race into Postgres, and the GiST exclusion constraint rejects the loser with `23P01`; our scheduler catches it and tries the next machine.

---

## 3. PostgreSQL `EXCLUDE USING gist` Constraint (`001_init.sql`)
1. Every assignment stores a half-open Postgres time range `tstzrange` (`slot`, e.g. `[08:00, 10:30)`).
2. The `btree_gist` extension allows GiST to combine UUID equality (`=`) with time-range overlap (`&&`).
3. Two constraints live on `assignments`: `ex_machine_no_overlap` and `ex_operator_no_overlap`, active whenever `status <> 'cancelled'`.
4. Back-to-back jobs (`08:00–10:00` and `10:00–12:00`) are allowed automatically because the range is half-open `[)`.
5. Double-booking is physically impossible inside Postgres — even if someone bypasses JavaScript completely (verified by our `node:test` suite).

**Likely Judge Questions:**
- **Q: Why not just check for overlaps in JavaScript before inserting?**
  A: JS checks suffer from race conditions between `SELECT` and `INSERT`. Moving the rule into Postgres makes it atomic.
- **Q: Does freeing a broken machine require deleting history?**
  A: No — cancelling sets `status = 'cancelled'`, which excludes the row from the partial constraint while preserving full audit history.
- **Q: Does `btree_gist` require PostGIS or Docker?**
  A: No — `btree_gist` ships built-in with standard PostgreSQL 16 on Windows.

---

## 4. Postgres Event Worker (`server/src/worker.js`)
1. Instead of adding Redis or Kafka, Dharti OS uses a Postgres `events` outbox table plus an in-process `EventEmitter`.
2. Domain routes simply call `emitEvent(topic, payload)` inside the same database ecosystem (`booking.created`, `rain.detected`, `machine.broken`, `job.closed`, `invoice.paid`, `tool.returned`).
3. `server/src/worker.js` polls pending rows every 1.5 seconds, tracks `attempts`, retries up to 3 times on failure, and marks rows `done` or `failed`.
4. Consumers handle Hindi WhatsApp/SMS notifications, 0%-GST invoice generation, optional on-chain anchoring, Farm Credit Passport tier refreshes, and post-harvest straw-reaper offers.
5. Zero external broker dependencies means any judge can run the entire platform locally on one laptop.

**Likely Judge Questions:**
- **Q: What happens if the worker crashes mid-job?**
  A: The row stays persisted in Postgres `events` and is automatically retried on restart (up to 3 attempts with `last_error` logged).
- **Q: How does this scale past a single Indore hub?**
  A: Swap the poller inside `worker.js` for Redis Streams / BullMQ later without changing a single route handler.
- **Q: Why keep notifications in a table instead of calling WhatsApp directly?**
  A: Storing them makes every Hindi message auditable in the chat-bubble log UI and keeps the hackathon demo fast and zero-cost.

---

## 5. `JobAnchor.sol` & `PassportRegistry.sol` (`chain/contracts/`)
1. `JobAnchor.sol` maps `bytes32 recordHash => uint256 timestamp`, emits `JobAnchored`, and rejects empty or duplicate hashes.
2. `PassportRegistry.sol` manages authorised agri-hub issuers (`onlyIssuer`), anchors signed Farm Credit Passport hashes, and supports `revoke(bytes32)`.
3. **Only 32-byte SHA-256 hashes ever touch the chain** — zero farmer names, zero phone numbers, zero GPS polygons, zero photos.
4. `server/src/modules/chain-client.js` uses `ethers` v6 plus `merkletreejs` to optionally batch daily job + ML decision hashes into one Merkle root.
5. When `CHAIN_ENABLED=false`, the whole app keeps working seamlessly and displays `"not anchored"` instead of failing.

**Likely Judge Questions:**
- **Q: Why batch daily Merkle roots instead of anchoring every job individually?**
  A: One transaction per day slashes Polygon gas fees by >95% while keeping every single job mathematically provable via Merkle proof.
- **Q: Does storing passport hashes on a public chain violate privacy?**
  A: No — banks only receive farmer details off-chain after checking the farmer's explicit `consent` flag; the chain stores irreversible random-looking hashes only.
- **Q: What happens if Polygon Amoy RPC is slow during harvest?**
  A: Job close completes instantly with local SHA-256 + secp256k1 signatures, and the background worker retries anchoring later.

---

## 6. FastAPI ML Service & Fallback (`ml/app.py` + `server/src/modules/ml-client.js`)
1. `ml/train.py` generates seeded synthetic Indore farm jobs (with injected diesel/meter fraud) and trains an `IsolationForest` + a `GradientBoostingRegressor` saved via `joblib`.
2. `POST /predict/anomaly` inspects `(hours, acres, diesel_litres, meter_delta)` and returns both a flag and a plain-English reason like `"diesel 3.1x expected for this acreage"`.
3. `POST /predict/demand` predicts expected bookings from `(rainfall_mm, week, crop)` to power the demand forecast chart beside the fair queue.
4. Node's `ml-client.js` calls FastAPI with a strict **2-second timeout**; if the ML service is down or slow, it falls back seamlessly to a 2x fleet-average SQL rule.
5. Every ML decision — live or fallback — is logged to `ml_decisions` with its `inputs_hash` and `model_version`, and included in the daily Merkle root.

**Likely Judge Questions:**
- **Q: Why do you need a fallback rule?**
  A: Tractors in rural Madhya Pradesh must never stop billing just because a Python ML container restarted.
- **Q: Why `IsolationForest` instead of deep learning?**
  A: Real fleets have thousands of normal jobs and very few labeled fraud examples. `IsolationForest` detects novel fuel/meter outliers with explainable ratios.
- **Q: Where do the training metrics come from?**
  A: Seeded synthetic data modeled on realistic Indore tractor ratios (~3.8 L diesel/acre, ~0.75 hr/acre) — clearly documented as synthetic until live hub logs accumulate.
