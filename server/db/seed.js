import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const isTest = process.argv.includes("--test");
const targetDb = isTest ? (process.env.PG_TEST_DATABASE || "dharti_test") : (process.env.PG_DATABASE || "dharti");
const TENANT_ID = process.env.DEFAULT_TENANT_ID || "00000000-0000-0000-0000-000000000001";
const MASTER_KEY = Buffer.from(
  (process.env.KEY_ENCRYPTION_MASTER_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef").slice(0, 64),
  "hex"
);
const GENESIS = "0".repeat(64);

const VILLAGES = [
  "Sanwer", "Depalpur", "Mhow", "Hatod", "Betma", "Gautampura", "Rau", "Simrol",
  "Kampel", "Kshipra", "Mangliya", "Palda", "Tejaji Nagar", "Pithampur", "Bijasan",
  "Sukhliya", "Bicholi Hapsi", "Ralamandal", "Asrawad", "Limbodi", "Baroli", "Khandwa Road",
  "Choral", "Manpur", "Harsola", "Kishanpura", "Badgonda", "Gawli Palasia", "Bhatkhedi", "Ajnod",
  "Kudana", "Palia", "Alwasa", "Barda", "Chittoda", "Dakachya", "Datoda", "Devguradia",
  "Kanadia", "Khudel",
];
const FIRST_NAMES = ["Ramesh", "Suresh", "Mahesh", "Dinesh", "Rajesh", "Prakash", "Kailash", "Govind", "Narayan", "Babulal", "Harish", "Mukesh", "Santosh", "Shyam", "Devendra", "Anil", "Kamlesh", "Vinod", "Rakesh", "Mohan"];
const LAST_NAMES = ["Patidar", "Choudhary", "Verma", "Malviya", "Jat", "Thakur", "Yadav", "Sharma", "Patel", "Kumawat"];
const OPERATOR_NAMES = ["Vikram Singh", "Arjun Malviya", "Deepak Verma", "Sunil Jat", "Rahul Patidar", "Manoj Yadav", "Pankaj Thakur", "Ajay Chouhan", "Rohit Parmar", "Nitin Rathore"];
const CROPS = ["soybean", "wheat", "gram", "cotton", "maize", "onion"];

// Computes deterministic SHA-256 hash of recursively sorted JSON so Postgres JSONB key order never breaks chains.
function sha256Json(obj) {
  const sortVal = (v) => {
    if (Array.isArray(v)) return v.map(sortVal);
    if (v && typeof v === "object" && !(v instanceof Date)) {
      return Object.keys(v).sort().reduce((a, k) => ({ ...a, [k]: sortVal(v[k]) }), {});
    }
    return v;
  };
  return crypto.createHash("sha256").update(JSON.stringify(sortVal(obj))).digest("hex");
}

// Generates a per-operator secp256k1 keypair and encrypts the private key with AES-256-GCM.
function makeEncryptedOperatorKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "secp256k1" });
  const pubPem = publicKey.export({ type: "spki", format: "pem" });
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MASTER_KEY, iv);
  const enc = Buffer.concat([cipher.update(privPem, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    pubPem,
    privKeyObj: privateKey,
    encPriv: `${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`,
  };
}

// Builds a square GeoJSON polygon matching the target acres near a village coordinate.
function makePolygon(lat, lng, acres) {
  const d = Math.sqrt(acres * 4046.86) / 111320;
  return { type: "Polygon", coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]] };
}

// Appends a hash-chained audit_log entry during seeding.
async function appendAudit(client, prevHash, actor, action, entityType, entityId, payload) {
  const hash = sha256Json({ prev_hash: prevHash, actor, action, entity_type: entityType, entity_id: String(entityId), payload });
  await client.query(
    `INSERT INTO audit_log(tenant_id, actor, action, entity_type, entity_id, payload, prev_hash, hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [TENANT_ID, actor, action, entityType, String(entityId), payload, prevHash, hash]
  );
  return hash;
}

// Idempotently seeds Indore demo data for Dharti OS (skips if villages already exist).
async function seed() {
  const client = new pg.Client({
    host: process.env.PG_HOST || "localhost",
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_ADMIN_USER || "postgres",
    password: process.env.PG_ADMIN_PASSWORD,
    database: targetDb,
  });
  await client.connect();
  try {
    const existing = await client.query("SELECT count(*)::int AS c FROM villages");
    if (existing.rows[0].c > 0) {
      console.log(`Database ${targetDb} already seeded (${existing.rows[0].c} villages). Skipping.`);
      return;
    }

    await client.query("BEGIN");
    await client.query(
      `INSERT INTO tenants(id, name, slug) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING`,
      [TENANT_ID, "Dharti Agri Rentals Indore", "dharti-indore"]
    );

    // Users covering all 6 RBAC roles (OTP login uses mock OTP 123456 in dev).
    const baseUsers = [
      ["9000000001", "Dharti Owner", "owner"],
      ["9000000002", "Anita Sharma", "staff"],
      ["9000000003", "Raju Mistri", "mechanic"],
      ["9000000004", "SBI Agri Desk", "bank"],
    ];
    for (const [phone, name, role] of baseUsers) {
      await client.query(
        `INSERT INTO users(tenant_id, phone, name, role) VALUES ($1,$2,$3,$4) ON CONFLICT (phone) DO NOTHING`,
        [TENANT_ID, phone, name, role]
      );
    }

    // District bigha->acre factors
    for (const [district, factor] of [["Indore", 0.62], ["Ujjain", 0.625], ["Dewas", 0.62], ["Dhar", 0.61]]) {
      await client.query(
        `INSERT INTO district_conversion(tenant_id, district, bigha_to_acre) VALUES ($1,$2,$3) ON CONFLICT (district) DO NOTHING`,
        [TENANT_ID, district, factor]
      );
    }

    // 40 Indore villages
    const villages = [];
    for (let i = 0; i < VILLAGES.length; i++) {
      const angle = (2 * Math.PI * i) / VILLAGES.length;
      const rad = 0.04 + (i % 5) * 0.032;
      const lat = +(22.7196 + Math.sin(angle) * rad).toFixed(5);
      const lng = +(75.8577 + Math.cos(angle) * rad).toFixed(5);
      const r = await client.query(
        `INSERT INTO villages(tenant_id, name, district, lat, lng) VALUES ($1,$2,'Indore',$3,$4) RETURNING *`,
        [TENANT_ID, VILLAGES[i], lat, lng]
      );
      villages.push(r.rows[0]);
    }

    // 2 farmer groups with agreed discount rates
    const g1 = (await client.query(
      `INSERT INTO groups(tenant_id, name, agreed_rate, machine_type) VALUES ($1,'Sanwer Soyabean Sangh',900,'tractor_rotavator') RETURNING *`,
      [TENANT_ID]
    )).rows[0];
    const g2 = (await client.query(
      `INSERT INTO groups(tenant_id, name, agreed_rate, machine_type) VALUES ($1,'Depalpur Kisan Samooh',820,'seed_drill') RETURNING *`,
      [TENANT_ID]
    )).rows[0];

    // 8 tractors, 5 seed drills, 2 combine harvesters, 2 straw reapers
    const machines = [];
    const fleetSpec = [
      ...Array.from({ length: 8 }, (_, i) => [`TR-0${i + 1}`, `Tractor+Rotavator ${i + 1}`, "tractor_rotavator", 1000, "hour", i === 0 ? 258 : 130 + i * 14, 250]),
      ...Array.from({ length: 5 }, (_, i) => [`SD-0${i + 1}`, `Seed Drill ${i + 1}`, "seed_drill", 900, "acre", 85 + i * 16, 200]),
      ...Array.from({ length: 2 }, (_, i) => [`CH-0${i + 1}`, `Combine Harvester ${i + 1}`, "combine_harvester", 2000, "acre", 320 + i * 45, 500]),
      ...Array.from({ length: 2 }, (_, i) => [`SR-0${i + 1}`, `Straw Reaper ${i + 1}`, "straw_reaper", 1200, "acre", 110 + i * 25, 300]),
    ];
    for (let i = 0; i < fleetSpec.length; i++) {
      const [code, name, type, rate, unit, hrs, due] = fleetSpec[i];
      const r = await client.query(
        `INSERT INTO machines(tenant_id, code, name, type, rate, rate_unit, engine_hours, service_due_hours, village_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [TENANT_ID, code, name, type, rate, unit, hrs, due, villages[i % 12].id]
      );
      machines.push(r.rows[0]);
    }

    // 10 operators with real encrypted secp256k1 keypairs
    const operators = [];
    const todayStr = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < OPERATOR_NAMES.length; i++) {
      const phone = `97550020${String(i).padStart(2, "0")}`;
      const u = (await client.query(
        `INSERT INTO users(tenant_id, phone, name, role) VALUES ($1,$2,$3,'operator') RETURNING id`,
        [TENANT_ID, phone, OPERATOR_NAMES[i]]
      )).rows[0];
      const keys = makeEncryptedOperatorKey();
      const skills = ["tractor_rotavator", "seed_drill", ...(i < 4 ? ["combine_harvester"] : []), ...(i < 5 ? ["straw_reaper"] : [])];
      const r = await client.query(
        `INSERT INTO operators(tenant_id, user_id, name, phone, skills, unavailable_dates, village_id, public_key, enc_private_key, hourly_rate)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,150) RETURNING *`,
        [TENANT_ID, u.id, OPERATOR_NAMES[i], phone, skills, i === 9 ? [todayStr] : [], villages[i].id, keys.pubPem, keys.encPriv]
      );
      operators.push({ ...r.rows[0], privKeyObj: keys.privKeyObj });
    }

    // 60 farmers with Bronze/Silver/Gold trust-tier spread + saved fields in acres
    const farmers = [];
    const fields = [];
    for (let i = 0; i < 60; i++) {
      const name = `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[Math.floor(i / FIRST_NAMES.length) % LAST_NAMES.length]} ${i >= 20 ? i + 1 : ""}`.trim();
      const phone = `982600${String(1000 + i)}`;
      const u = (await client.query(
        `INSERT INTO users(tenant_id, phone, name, role) VALUES ($1,$2,$3,'farmer') RETURNING id`,
        [TENANT_ID, phone, name]
      )).rows[0];
      const v = villages[i % 20];
      const grp = i < 8 ? g1.id : i < 14 ? g2.id : null;
      const tier = i % 3 === 0 ? "Gold" : i % 3 === 1 ? "Silver" : "Bronze";
      const consent = i % 2 === 0;
      const f = (await client.query(
        `INSERT INTO farmers(tenant_id, user_id, village_id, group_id, name, phone, district, consent, consent_updated_at, trust_tier)
         VALUES ($1,$2,$3,$4,$5,$6,'Indore',$7,$8,$9) RETURNING *`,
        [TENANT_ID, u.id, v.id, grp, name, phone, consent, consent ? new Date() : null, tier]
      )).rows[0];
      farmers.push(f);

      const bigha = +(2 + (i % 8) * 1.1).toFixed(1);
      const acres = +(bigha * 0.62).toFixed(2);
      const fld = (await client.query(
        `INSERT INTO fields(tenant_id, farmer_id, village_id, name, geojson, acres, original_bigha, crop)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [TENANT_ID, f.id, v.id, `${name.split(" ")[0]} Plot 1`, makePolygon(v.lat, v.lng, acres), acres, bigha, CROPS[i % CROPS.length]]
      )).rows[0];
      fields.push(fld);
    }

    // 5 small tools + 2 loans (1 late, 1 damaged)
    const tools = [];
    const toolNames = ["Battery Sprayer 16L", "Power Weeder", "Manual Seed Planter", "Brush Cutter", "Earth Auger"];
    for (let i = 0; i < toolNames.length; i++) {
      const r = (await client.query(
        `INSERT INTO tools(tenant_id, code, name, status) VALUES ($1,$2,$3,$4) RETURNING *`,
        [TENANT_ID, `TL-0${i + 1}`, toolNames[i], i === 0 ? "loaned" : i === 1 ? "damaged" : "available"]
      )).rows[0];
      tools.push(r);
    }
    await client.query(
      `INSERT INTO tool_loans(tenant_id, tool_id, farmer_id, out_at, due_at, condition_out, status)
       VALUES ($1,$2,$3,now() - interval '5 days', now() - interval '2 days', 'ok', 'out')`,
      [TENANT_ID, tools[0].id, farmers[4].id]
    );
    await client.query(
      `INSERT INTO tool_loans(tenant_id, tool_id, farmer_id, out_at, due_at, returned_at, condition_out, condition_in, late_fee, damage_charge, deposit_refund, status)
       VALUES ($1,$2,$3,now() - interval '6 days', now() - interval '4 days', now() - interval '3 days', 'ok', 'damaged', 300, 250, 450, 'returned')`,
      [TENANT_ID, tools[1].id, farmers[5].id]
    );

    // Parts & service log
    await client.query(
      `INSERT INTO parts(tenant_id, sku, name, stock, reorder_level, unit_cost) VALUES
       ($1,'PT-001','Rotavator Blade L-Type',24,10,180),
       ($1,'PT-002','Tractor Oil Filter',3,5,320),
       ($1,'PT-003','Fuel Injector Nozzle',6,4,950)`,
      [TENANT_ID]
    );
    await client.query(
      `INSERT INTO service_log(tenant_id, machine_id, description, cost, engine_hours_at_service)
       VALUES ($1,$2,'200h oil and filter service',2400,200)`,
      [TENANT_ID, machines[0].id]
    );

    // Loans, EMI schedule, and 40% SMAM harvester subsidy
    const loan = (await client.query(
      `INSERT INTO loans(tenant_id, machine_id, lender, principal, interest_rate, start_date)
       VALUES ($1,$2,'HDFC Agri Finance',650000,9.25,current_date - 180) RETURNING *`,
      [TENANT_ID, machines[0].id]
    )).rows[0];
    for (let m = 0; m < 3; m++) {
      await client.query(
        `INSERT INTO emi_schedule(tenant_id, loan_id, due_date, amount, paid)
         VALUES ($1,$2,current_date + ($3 * 30),14500,$4)`,
        [TENANT_ID, loan.id, m, m === 0]
      );
    }
    await client.query(
      `INSERT INTO subsidies(tenant_id, machine_id, scheme, expected_amount, received_amount, status)
       VALUES ($1,$2,'SMAM 40% Combine Harvester Subsidy',720000,0,'claimed')`,
      [TENANT_ID, machines[13].id]
    );

    // 6 completed jobs with valid chained SHA-256 hashes & secp256k1 signatures (job #6 pre-flagged anomaly)
    let prevJobHash = GENESIS;
    let prevAuditHash = await appendAudit(client, GENESIS, "seed", "database_seeded", "system", "init", { villages: 40, farmers: 60, machines: machines.length });
    const doneSpecs = [
      [0, 0, 250, 252.5, 3.0, 11, false, null],
      [1, 1, 140, 143.0, 3.8, 14, false, null],
      [2, 8, 85, 88.0, 4.0, 15, false, null],
      [3, 13, 320, 323.5, 6.0, 24, false, null],
      [4, 2, 155, 157.0, 2.5, 9, false, null],
      [5, 3, 170, 172.0, 2.0, 26, true, "diesel 3.4x expected for this acreage"],
    ];
    for (let i = 0; i < doneSpecs.length; i++) {
      const [fi, mi, sm, em, ac, dl, flagged, reason] = doneSpecs[i];
      const f = farmers[fi];
      const m = machines[mi];
      const op = operators[i];
      const fld = fields[fi];
      const bk = (await client.query(
        `INSERT INTO bookings(tenant_id, farmer_id, field_id, village_id, group_id, machine_type, acres, crop, needed_date, estimated_hours, status, channel, agreed_rate, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,current_date - $9::int,$10,'completed','web',$11,now() - ($9 || ' days')::interval) RETURNING *`,
        [TENANT_ID, f.id, fld.id, f.village_id, f.group_id, m.type, ac, fld.crop, 6 - i, +(em - sm).toFixed(2), m.rate]
      )).rows[0];
      const jobId = crypto.randomUUID();
      const photoSha = crypto.createHash("sha256").update(`seed-photo-${jobId}`).digest("hex");
      const canonical = {
        id: jobId,
        booking_id: bk.id,
        start_meter: sm,
        end_meter: em,
        acres_done: ac,
        diesel_litres: dl,
        photo_sha256: photoSha,
        farmer_confirmed: true,
        prev_hash: prevJobHash,
      };
      const recordHash = sha256Json(canonical);
      const sig = crypto.sign("sha256", Buffer.from(recordHash, "utf8"), op.privKeyObj).toString("hex");
      const job = (await client.query(
        `INSERT INTO jobs(id, tenant_id, booking_id, machine_id, operator_id, status, start_meter, end_meter, started_at, closed_at, area_geojson, acres_done, diesel_litres, photo_sha256, photo_path, farmer_confirmed, operator_sig, record_hash, prev_hash, flagged, flag_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()-interval '3 hours',now(),$9,$10,$11,$12,$13,true,$14,$15,$16,$17,$18) RETURNING *`,
        [jobId, TENANT_ID, bk.id, m.id, op.id, flagged ? "flagged" : "verified", sm, em, fld.geojson, ac, dl, photoSha, `seed_${i + 1}.jpg`, sig, recordHash, prevJobHash, flagged, reason]
      )).rows[0];
      prevJobHash = recordHash;

      await client.query(
        `INSERT INTO diesel_fills(tenant_id, machine_id, job_id, litres, cost) VALUES ($1,$2,$3,$4,$5)`,
        [TENANT_ID, m.id, job.id, dl, +(dl * 96).toFixed(2)]
      );

      const qty = m.rate_unit === "hour" ? +(em - sm).toFixed(2) : ac;
      const total = +(qty * Number(m.rate)).toFixed(2);
      const inv = (await client.query(
        `INSERT INTO invoices(tenant_id, invoice_no, job_id, farmer_id, village_id, subtotal, gst_rate, gst_amount, total, status)
         VALUES ($1,$2,$3,$4,$5,$6,0,0,$6,$7) RETURNING *`,
        [TENANT_ID, `DH-2026-000${i + 1}`, job.id, f.id, f.village_id, total, i < 4 ? "paid" : "unpaid"]
      )).rows[0];
      await client.query(
        `INSERT INTO invoice_items(tenant_id, invoice_id, description, qty, unit, unit_price, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [TENANT_ID, inv.id, `${m.name} hire (No GST)`, qty, m.rate_unit, m.rate, total]
      );
      if (i < 4) {
        await client.query(
          `INSERT INTO payments(tenant_id, invoice_id, mode, amount, reference) VALUES ($1,$2,$3,$4,$5)`,
          [TENANT_ID, inv.id, i % 2 === 0 ? "upi" : "cash", total, `SEED-PAY-${i + 1}`]
        );
      }
      prevAuditHash = await appendAudit(client, prevAuditHash, op.phone, "job_closed", "job", job.id, { record_hash: recordHash, flagged, flag_reason: reason });
    }

    // Remaining 24 bookings in mixed states (total = 30 bookings)
    const mtypes = ["tractor_rotavator", "seed_drill", "combine_harvester", "straw_reaper"];
    for (let i = 6; i < 30; i++) {
      const f = farmers[i];
      const fld = fields[i];
      const status = i >= 24 ? "draft" : i >= 18 ? "rain_hold" : "pending";
      const ch = status === "draft" ? "missed_call" : i % 5 === 0 ? "voice" : "web";
      await client.query(
        `INSERT INTO bookings(tenant_id, farmer_id, field_id, village_id, group_id, machine_type, acres, crop, needed_date, estimated_hours, status, rain_hold, channel, transcript, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,current_date + $9::int,$10,$11,$12,$13,$14,now() - ($15 || ' hours')::interval)`,
        [TENANT_ID, f.id, fld.id, f.village_id, f.group_id, mtypes[i % mtypes.length], fld.acres, fld.crop, i % 2, Math.max(1, +(fld.acres * 0.75).toFixed(1)), status, status === "rain_hold", ch, ch === "voice" ? "Mujhe kal rotavator chahiye teen bigha ke liye" : null, 30 - i]
      );
    }

    // Sample Hindi notifications + ML decision record
    await client.query(
      `INSERT INTO notifications(tenant_id, farmer_id, phone, channel, message) VALUES
       ($1,$2,$3,'whatsapp',$4),
       ($1,$5,$6,'sms',$7)`,
      [
        TENANT_ID, farmers[0].id, farmers[0].phone,
        `नमस्ते ${farmers[0].name}, आपकी बुकिंग दर्ज हो गई है। कोई GST नहीं लागू है। - धरती एग्री रेंटल्स`,
        farmers[5].id, farmers[5].phone,
        `चेतावनी: जॉब में डीजल अपेक्षा से 3.4x दर्ज हुआ है। कृपया जाँच करें।`,
      ]
    );
    await client.query(
      `INSERT INTO ml_decisions(tenant_id, model, model_version, inputs_hash, output, source)
       VALUES ($1,'isolation_forest_anomaly','1.0.0',$2,$3,'seed_heuristic')`,
      [TENANT_ID, sha256Json({ hours: 2, acres: 2, diesel_litres: 26, meter_delta: 2 }), { flagged: true, reason: "diesel 3.4x expected for this acreage" }]
    );

    await client.query("COMMIT");
    console.log(`Seeded ${targetDb}: 40 villages, ${machines.length} machines, 10 operators, 60 farmers, 30 bookings, 6 signed jobs (1 flagged), 5 tools, 2 loans, 1 subsidy.`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

seed().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
