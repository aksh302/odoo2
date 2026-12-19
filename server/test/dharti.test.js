import test from "node:test";
import assert from "node:assert/strict";
import { seed } from "../seed.js";
import { getFairQueue, hasOverlap } from "../scheduler.js";
import { sealJob, verifyChain } from "../trust.js";
import { calcToolSettlement } from "../routes.js";

test("no double-booking: overlapping machine or operator slot is refused", () => {
  const existing = [{ machine_id: "M-1", operator_id: "O-1", start: "2026-12-20T08:00:00Z", end: "2026-12-20T11:00:00Z" }];
  assert.equal(hasOverlap(existing, { machine_id: "M-1", operator_id: "O-2", start: "2026-12-20T10:00:00Z", end: "2026-12-20T12:00:00Z" }), true);
  assert.equal(hasOverlap(existing, { machine_id: "M-2", operator_id: "O-1", start: "2026-12-20T09:00:00Z", end: "2026-12-20T10:00:00Z" }), true);
  assert.equal(hasOverlap(existing, { machine_id: "M-1", operator_id: "O-1", start: "2026-12-20T11:00:00Z", end: "2026-12-20T13:00:00Z" }), false);
});

test("fair queue order: oldest waiting booking always appears first", () => {
  seed();
  const queue = getFairQueue();
  assert.ok(queue.length >= 2);
  for (let i = 1; i < queue.length; i++) {
    assert.ok(new Date(queue[i - 1].created_at) <= new Date(queue[i].created_at));
  }
});

test("tool late fee + damage deduction comes out of Rs 1000 deposit", () => {
  const due = new Date("2026-12-10T10:00:00Z").toISOString();
  const ret = new Date("2026-12-12T12:00:00Z").toISOString(); // 3 late days -> Rs 900? ceil(50/24)=3
  const res = calcToolSettlement({ due_at: due }, ret, 200);
  assert.equal(res.lateDays, 3);
  assert.equal(res.late_fee, 900);
  assert.equal(res.damage_charge, 200);
  assert.equal(res.deposit_refund, 0);

  const res2 = calcToolSettlement({ due_at: due }, new Date("2026-12-11T09:00:00Z").toISOString(), 250);
  assert.equal(res2.lateDays, 1);
  assert.equal(res2.late_fee, 300);
  assert.equal(res2.deposit_refund, 450);
});

test("hash chain tamper detection catches edited job record", () => {
  const j1 = sealJob({ id: "J-1", booking_id: "B-1", start_meter: 100, end_meter: 102, acres_done: 2, diesel_litres: 8, photo_name: "a.jpg", farmer_confirmed: true }, null);
  const j2 = sealJob({ id: "J-2", booking_id: "B-2", start_meter: 50, end_meter: 53, acres_done: 3, diesel_litres: 11, photo_name: "b.jpg", farmer_confirmed: true }, j1.record_hash);
  assert.equal(verifyChain([j1, j2]).valid, true);

  const tampered = [{ ...j1 }, { ...j2, diesel_litres: 35 }];
  const check = verifyChain(tampered);
  assert.equal(check.valid, false);
  assert.equal(check.broken_id, "J-2");
});
