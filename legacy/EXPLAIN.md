# Dharti OS — Plain-English Demo Guide (`EXPLAIN.md`)

Use this cheat sheet to walk judges through the 5 technical pillars in plain English.

---

## 1. `api/app/trust.py` (Hash Chain & Signing)
1. When a job closes, `trust.py` packs the immutable facts (meters, polygon, acres, diesel, photo SHA-256, OTP flag, timestamps) into sorted canonical JSON.
2. It hashes that JSON with SHA-256 (`record_hash`) and signs it with the operator's `secp256k1` ECDSA key (`operator_sig`).
3. Every major event — bookings, breakdowns, invoices, payments, **and ML decisions** — is appended to `audit_log` along with the previous row's hash (`prev_hash`).
4. The API connects as `dharti_app`, a restricted Postgres role that can only `INSERT` and `SELECT` on `audit_log` (never `UPDATE`, `DELETE`, or `TRUNCATE`).
5. `GET /verify/audit` walks every row from row 1 forward; if anyone (even a DBA) edits a single character, the hash chain breaks and turns the UI **RED** with the exact broken row ID.

**Likely Judge Questions:**
- **Q: Why do you need both a hash chain and ECDSA signatures?**
  A: The signature proves *which operator* submitted the job; the hash chain proves *nobody altered the history later* — even in the database.
- **Q: What stops a hacker who compromises the FastAPI server from deleting `audit_log`?**
  A: The API uses the `dharti_app` DB role, which has `UPDATE/DELETE/TRUNCATE` revoked on `audit_log`, so Postgres itself refuses the query.
- **Q: Wait — if a superuser edits row 5 *and* recomputes rows 5..N, wouldn't the local chain look valid?**
  A: Yes — that is exactly why job hashes are also anchored externally on `JobAnchor.sol`. Rewriting Postgres cannot rewrite the blockchain timestamp.

---

## 2. `api/app/scheduler.py` (Fair Queue & Re-Solve)
1. Farmers are served strictly oldest-first (`priority ASC, created_at ASC`) so small farmers cannot be bumped by larger ones.
2. Group rates (e.g., Sanwer Soyabean Sangh at Rs 900/hr) are automatically honoured when picking the booking rate.
3. For each booking, the scheduler estimates travel time directly from village GPS coordinates (Haversine formula — no giant matrix table), checks operator skills and `unavailable_dates`, and picks the closest free machine/operator slot.
4. On `/rain-event`, harvest/sowing jobs get `rain_hold`, dates shift forward, existing scheduled slots are cancelled, and the queue re-solves cleanly.
5. When a machine is marked `broken`, displaced farmers get boosted to `priority = 50`, the queue re-solves onto healthy machines, and affected farmers receive mock SMS updates.

**Likely Judge Questions:**
- **Q: Why greedy scheduling instead of OR-Tools/AI optimisation?**
  A: For 17 machines and 40 villages, greedy is instant, deterministic, and easy to explain to farmers ("you waited longest, so you're next"). OR-Tools can plug into `_find_slot()` later without changing any DB schema.
- **Q: What if two staff members press "Run Scheduler" at the exact same millisecond?**
  A: Both race into Postgres, and the GiST exclusion constraint rejects the second overlapping insert (`IntegrityError`). Our code catches it inside a savepoint and moves to the next free slot.
- **Q: Why compute travel time with Haversine instead of Google Maps API?**
  A: Zero cost, works offline, and accurate enough for rural tractor speeds (~22 km/h) across Indore villages.

---

## 3. PostgreSQL `EXCLUDE USING gist` Constraint (`api/app/models.py`)
1. Every assignment stores a PostgreSQL `tstzrange` (`slot`, e.g., `[08:00, 10:30)`).
2. With the `btree_gist` extension enabled, `assignments` declares two `EXCLUDE USING gist` constraints: one on `(machine_id, slot)` and one on `(operator_id, slot)`.
3. They apply to all rows where `status <> 'cancelled'`, so rain-shifted or broken-machine cancellations free up the slot automatically.
4. This rule lives *inside the database engine itself*, not just in Python `if` statements.
5. That means double-booking a tractor or operator is mathematically impossible — even under concurrent requests or direct SQL scripts.

**Likely Judge Questions:**
- **Q: Why not just check for overlaps in Python before inserting?**
  A: Application checks have a race condition (TOCTOU) between the `SELECT` and the `INSERT`. Postgres `EXCLUDE USING gist` is atomic and race-free.
- **Q: Why did you keep `btree_gist` after removing PostGIS?**
  A: `btree_gist` is a tiny built-in Postgres extension that only lets GiST index a UUID (`=`) alongside a time range (`&&`). You don't need PostGIS at all for that.
- **Q: Do back-to-back jobs (08:00–10:00 and 10:00–12:00) conflict?**
  A: No! We store half-open ranges `[start, end)`, so a job ending at 10:00 never overlaps one starting at 10:00.

---

## 4. `chain/contracts/JobAnchor.sol` (Minimal On-Chain Registry)
1. `JobAnchor.sol` is a 24-line Solidity contract that stores only a mapping: `bytes32 recordHash => uint256 timestamp`.
2. **Zero PII, zero names, zero GPS polygons, zero photos** ever touch the blockchain — only the 32-byte SHA-256 fingerprint.
3. `anchor(bytes32)` rejects empty or duplicate hashes, stamps `block.timestamp`, and emits `JobAnchored`.
4. `verify(bytes32)` is a free read-only call returning `(exists, timestamp)` so anyone can confirm a receipt matches what was committed.
5. Locally it runs on Hardhat (`http://127.0.0.1:8545`); switching to Polygon Amoy is just updating `.env` with an RPC URL and contract address.

**Likely Judge Questions:**
- **Q: Doesn't putting farm data on a public blockchain violate farmer privacy?**
  A: Nothing readable goes on-chain — only an irreversible SHA-256 hash. Even if someone inspects the contract, they only see random 32-byte hex strings.
- **Q: Isn't anchoring every single job expensive on mainnet?**
  A: On Polygon Amoy/PoS it's fractions of a cent, and in production we would batch all daily hashes into a single Merkle root anchored once per night (one transaction per day).
- **Q: What happens if the farmer's area is offline or the RPC node is down?**
  A: Job closing still succeeds locally with the DB hash chain and secp256k1 signature; `chain.status` reports `chain_disabled_or_unreachable` so the anchor can be retried later.

---

## 5. `api/app/ml.py` (Anomaly Detection & Rain Forecast)
1. `ml.py` is fully self-contained: it generates seeded synthetic Indore farm jobs (with injected diesel/meter/acreage fraud) and trains both models in memory on first call.
2. **Job anomaly**: `IsolationForest` inspects `(hours, acres, diesel_litres, meter_delta)` and flags suspicious closes before payout.
3. Instead of returning a cryptic score alone, `_explain_anomaly()` outputs a plain-English reason like `"diesel 3.1x expected for this acreage"` so staff know exactly what to verify.
4. **Rain demand forecast**: `GradientBoostingRegressor` takes `(rainfall_mm, week, crop)` and predicts expected bookings to power the **Rain Event** button.
5. Every ML prediction is logged directly into `audit_log` with an `inputs_hash` — so AI flags are tamper-evident too.

**Likely Judge Questions:**
- **Q: Why synthetic data instead of a real dataset?**
  A: For a 24-hour hackathon MVP without historical Dharti logs, seeded synthetic data encoded with realistic Indore ratios (~3.8 L diesel/acre, ~0.75 hr/acre) gives a reproducible baseline that swaps cleanly to real DB exports later.
- **Q: Why `IsolationForest` instead of a supervised classifier?**
  A: In real fleets you have lots of normal jobs and very few confirmed fraud labels. Unsupervised anomaly detection catches *new* fraud patterns automatically.
- **Q: Can an ML flag falsely block a farmer's work?**
  A: Never — it only flags the job (`status="flagged"`) with a plain-English reason for staff review; the farmer's OTP receipt and invoice are still recorded cleanly.
