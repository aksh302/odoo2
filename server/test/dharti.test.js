process.env.NODE_ENV = "test";
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

// Ensure db.js connects to dharti_test BEFORE importing app modules.
const { closePool, DEFAULT_TENANT_ID, query } = await import("../src/db.js");
const { createApp } = await import("../src/index.js");
const { verifyAuditChain, verifyJobById } = await import("../src/modules/audit.js");
const { calculateToolReturn } = await import("../src/modules/tools.js");
const { processPendingEvents } = await import("../src/worker.js");

let server;
let baseUrl;
let admin;

test.before(async () => {
  admin = new pg.Client({
    host: process.env.PG_HOST || "localhost",
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_ADMIN_USER || "postgres",
    password: process.env.PG_ADMIN_PASSWORD,
    database: process.env.PG_TEST_DATABASE || "dharti_test",
  });
  await admin.connect();
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) server.close();
  if (admin) await admin.end();
  await closePool();
});

test("no double-booking: Postgres GiST constraint rejects overlap even bypassing JS", async () => {
  const bks = (await query("SELECT id FROM bookings LIMIT 2")).rows;
  const ms = (await query("SELECT id FROM machines LIMIT 2")).rows;
  const ops = (await query("SELECT id FROM operators LIMIT 2")).rows;
  await admin.query("DELETE FROM assignments WHERE slot && tstzrange('2032-01-01'::timestamptz, '2032-01-05'::timestamptz)");

  await query(
    `INSERT INTO assignments(tenant_id, booking_id, machine_id, operator_id, slot, status)
     VALUES ($1,$2,$3,$4,tstzrange('2032-01-02T08:00:00Z','2032-01-02T11:00:00Z','[)'),'scheduled')`,
    [DEFAULT_TENANT_ID, bks[0].id, ms[0].id, ops[0].id]
  );

  // Overlapping machine slot -> must throw Postgres exclusion_violation (23P01)
  await assert.rejects(
    () =>
      query(
        `INSERT INTO assignments(tenant_id, booking_id, machine_id, operator_id, slot, status)
         VALUES ($1,$2,$3,$4,tstzrange('2032-01-02T09:00:00Z','2032-01-02T12:00:00Z','[)'),'scheduled')`,
        [DEFAULT_TENANT_ID, bks[1].id, ms[0].id, ops[1].id]
      ),
    (err) => err.code === "23P01"
  );

  // Overlapping operator slot -> must also throw 23P01
  await assert.rejects(
    () =>
      query(
        `INSERT INTO assignments(tenant_id, booking_id, machine_id, operator_id, slot, status)
         VALUES ($1,$2,$3,$4,tstzrange('2032-01-02T10:00:00Z','2032-01-02T13:00:00Z','[)'),'scheduled')`,
        [DEFAULT_TENANT_ID, bks[1].id, ms[1].id, ops[0].id]
      ),
    (err) => err.code === "23P01"
  );

  await admin.query("DELETE FROM assignments WHERE slot && tstzrange('2032-01-01'::timestamptz, '2032-01-05'::timestamptz)");
});

test("fair queue order: ordered strictly by priority then waiting time", async () => {
  const res = await fetch(`${baseUrl}/queue`);
  assert.equal(res.status, 200);
  const { queue } = await res.json();
  assert.ok(queue.length >= 2);
  for (let i = 1; i < queue.length; i++) {
    const prevKey = [queue[i - 1].priority, new Date(queue[i - 1].created_at).getTime()];
    const currKey = [queue[i].priority, new Date(queue[i].created_at).getTime()];
    assert.ok(prevKey[0] < currKey[0] || (prevKey[0] === currKey[0] && prevKey[1] <= currKey[1]));
  }
});

test("tool late fee (Rs300/day) and damage deduction come out of Rs1000 deposit", () => {
  const dueAt = "2026-12-10T10:00:00Z";
  const r1 = calculateToolReturn({ deposit: 1000, lateFeePerDay: 300, dueAt, returnedAt: "2026-12-11T09:00:00Z", damageCharge: 250 });
  assert.equal(r1.late_days, 1);
  assert.equal(r1.late_fee, 300);
  assert.equal(r1.damage_charge, 250);
  assert.equal(r1.deposit_refund, 450);

  const r2 = calculateToolReturn({ deposit: 1000, lateFeePerDay: 300, dueAt, returnedAt: "2026-12-14T11:00:00Z", damageCharge: 300 });
  assert.equal(r2.deposit_refund, 0);
});

test("hash chain tamper detection: dharti_app cannot UPDATE audit_log, superuser edit turns verify RED", async () => {
  // Restricted role must be blocked from updating audit_log.
  await assert.rejects(
    () => query("UPDATE audit_log SET actor = 'evil' WHERE id = (SELECT max(id) FROM audit_log)"),
    (err) => err.code === "42501"
  );
  assert.equal((await verifyAuditChain()).valid, true);

  const target = (await admin.query("SELECT id, actor FROM audit_log ORDER BY id DESC LIMIT 1")).rows[0];
  try {
    await admin.query("UPDATE audit_log SET actor = 'TAMPERED' WHERE id = $1", [target.id]);
    const res = await verifyAuditChain();
    assert.equal(res.valid, false);
    assert.equal(res.broken_at_id, Number(target.id));
  } finally {
    await admin.query("UPDATE audit_log SET actor = $1 WHERE id = $2", [target.actor, target.id]);
  }
  assert.equal((await verifyAuditChain()).valid, true);
});

test("job hash verify: valid signature passes, edited diesel_litres fails", async () => {
  const job = (await query("SELECT id, diesel_litres FROM jobs WHERE record_hash IS NOT NULL LIMIT 1")).rows[0];
  const ok = await verifyJobById(job.id);
  assert.equal(ok.valid, true);
  assert.equal(ok.signature_valid, true);

  try {
    await admin.query("UPDATE jobs SET diesel_litres = $1 WHERE id = $2", [Number(job.diesel_litres) + 20, job.id]);
    const bad = await verifyJobById(job.id);
    assert.equal(bad.valid, false);
    assert.equal(bad.db_hash_match, false);
  } finally {
    await admin.query("UPDATE jobs SET diesel_litres = $1 WHERE id = $2", [job.diesel_litres, job.id]);
  }
});

test("JWT/RBAC denial + event worker drains booking.created into notifications", async () => {
  // Unauthenticated access to protected route -> 401
  const noAuth = await fetch(`${baseUrl}/auth/me`);
  assert.equal(noAuth.status, 401);

  // Login as bank role with mock OTP 123456
  const loginRes = await fetch(`${baseUrl}/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9000000004", otp: "123456" }),
  });
  assert.equal(loginRes.status, 200);
  const { access_token, user } = await loginRes.json();
  assert.equal(user.role, "bank");

  // Bank role cannot create saved farmer fields -> 403
  const farmer = (await query("SELECT id FROM farmers LIMIT 1")).rows[0];
  const forbidden = await fetch(`${baseUrl}/farmers/${farmer.id}/fields`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${access_token}` },
    body: JSON.stringify({ name: "Hack Plot", acres: 2 }),
  });
  assert.equal(forbidden.status, 403);

  // Event worker processes booking.created into notifications table
  await processPendingEvents(50);
  const bkRes = await fetch(`${baseUrl}/bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ farmer_id: farmer.id, machine_type: "tractor_rotavator", bigha: 4, needed_date: "2026-12-22" }),
  });
  assert.equal(bkRes.status, 201);
  const processed = await processPendingEvents(10);
  assert.ok(processed >= 1);
});
