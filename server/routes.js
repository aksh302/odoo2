import { Router } from "express";
import {
  addBooking, addFarmer, addInvoice, addPayment, addToolLoan,
  findBookingById, findFarmerById, findFarmerByPhone, findJobById, findMachineById, findOpenLoanForTool, findToolById, findVillageById,
  getBookings, getDistrictFactor, getFarmers, getFinanceItems, getInvoices, getJobs, getMachines, getOperators, getParts, getPayments, getToolLoans, getTools, getVillages,
  updateBooking, updateInvoice, updateJob, updateMachine, updateTool, updateToolLoan,
} from "./store.js";
import { assignPendingBookings, getEffectiveRate, getFairQueue, markMachineBroken, releaseRainAndReassign } from "./scheduler.js";
import { sealJob, verifyChain } from "./trust.js";

export const router = Router();
const LATE_FEE_PER_DAY = 300;
const TOOL_DEPOSIT = 1000;

// Builds a Hindi booking confirmation template string for mock SMS/WhatsApp display.
const hindiMsg = (name, type, acres, date) => `नमस्ते ${name}, आपकी ${type} (${acres} एकड़, ${date}) बुकिंग दर्ज हुई। कोई GST नहीं। - धरती एग्री रेंटल्स`;

// Computes tool check-in settlement (late fee Rs300/day + damage deducted from Rs1000 deposit).
export function calcToolSettlement(loan, returnedAt, damageCharge = 0) {
  const lateMs = new Date(returnedAt).getTime() - new Date(loan.due_at).getTime();
  const lateDays = lateMs > 0 ? Math.ceil(lateMs / 86400000) : 0;
  const late_fee = lateDays * LATE_FEE_PER_DAY;
  const damage = Math.max(0, Number(damageCharge) || 0);
  const deposit_refund = Math.max(0, TOOL_DEPOSIT - late_fee - damage);
  return { lateDays, late_fee, damage_charge: damage, deposit_refund };
}

// Exposes health check for quick startup verification.
router.get("/health", (_req, res) => res.json({ status: "ok", app: "dharti-simple" }));
// Returns seeded villages for booking and travel display.
router.get("/villages", (_req, res) => res.json(getVillages()));
// Returns farmers with saved acres for autofill and dropdowns.
router.get("/farmers", (_req, res) => res.json(getFarmers()));
// Returns fleet machines with service-due warning computed from hours.
router.get("/machines", (_req, res) => res.json(getMachines().map((m) => ({ ...m, service_due: m.engine_hours >= m.service_due_hours }))));
// Returns operators with leave dates.
router.get("/operators", (_req, res) => res.json(getOperators()));
// Returns spare parts with low-stock warning against reorder_level.
router.get("/parts", (_req, res) => res.json(getParts().map((p) => ({ ...p, low_stock: p.stock <= p.reorder_level }))));
// Returns loan EMIs and the 40% harvester subsidy claim.
router.get("/finance", (_req, res) => res.json(getFinanceItems()));
// Returns invoices for billing and dues views.
router.get("/invoices", (_req, res) => res.json(getInvoices()));
// Returns recorded payments.
router.get("/payments", (_req, res) => res.json(getPayments()));

// Converts bigha to acres using the per-district factor table (default 0.62).
router.get("/convert", (req, res) => {
  const bigha = Number(req.query.bigha || 0);
  const factor = getDistrictFactor(req.query.district || "Indore");
  res.json({ bigha, factor, acres: +(bigha * factor).toFixed(2) });
});

// Lists bookings and creates single or multi-farmer group bookings with Hindi confirmation.
router.get("/bookings", (_req, res) => res.json(getBookings()));
router.post("/bookings", (req, res) => {
  const { farmer_id, farmer_ids, village_id, machine_type, acres, bigha, crop, needed_date, group_name } = req.body;
  const ids = Array.isArray(farmer_ids) && farmer_ids.length ? farmer_ids : [farmer_id];
  const created = [];
  for (const fid of ids) {
    const farmer = findFarmerById(fid);
    if (!farmer) continue;
    const vid = village_id || farmer.village_id;
    const village = findVillageById(vid);
    const areaAcres = bigha ? +(Number(bigha) * getDistrictFactor(village?.district)).toFixed(2) : Number(acres || farmer.saved_acres || 2);
    const bk = addBooking({ farmer_id: farmer.id, village_id: vid, machine_type: machine_type || "tractor_rotavator", acres: areaAcres, crop: crop || farmer.default_crop || "soybean", needed_date: needed_date || new Date().toISOString().slice(0, 10), status: "pending", group_name: group_name || farmer.group_name || null, source: "app" });
    created.push({ ...bk, confirmation_hi: hindiMsg(farmer.name, bk.machine_type, bk.acres, bk.needed_date) });
  }
  if (!created.length) return res.status(404).json({ error: "Farmer not found" });
  res.status(201).json(created.length === 1 ? created[0] : { count: created.length, bookings: created, confirmation_hi: `${created.length} किसानों की ग्रुप बुकिंग दर्ज हुई (${group_name || "group"})। कोई GST नहीं।` });
});

// Simulates a missed-call IVR callback by creating a draft booking from a phone number.
router.post("/intake/missed-call", (req, res) => {
  const phone = String(req.body.phone || "9826999999");
  let farmer = findFarmerByPhone(phone);
  if (!farmer) {
    const v = getVillages()[0];
    farmer = addFarmer({ name: `Caller ${phone.slice(-4)}`, phone, village_id: v.id, saved_acres: 2.5, default_crop: "soybean", group_name: null });
  }
  const bk = addBooking({ farmer_id: farmer.id, village_id: farmer.village_id, machine_type: req.body.machine_type || "tractor_rotavator", acres: farmer.saved_acres, crop: farmer.default_crop, needed_date: new Date().toISOString().slice(0, 10), status: "draft", group_name: farmer.group_name, source: "missed_call" });
  res.status(201).json({ ...bk, farmer_name: farmer.name, confirmation_hi: hindiMsg(farmer.name, bk.machine_type, bk.acres, bk.needed_date) });
});

// Exposes the transparent oldest-first fair queue.
router.get("/queue", (_req, res) => res.json({ queue: getFairQueue() }));
// Runs greedy assignment for all pending bookings respecting overlaps and travel time.
router.post("/queue/assign", (_req, res) => res.json(assignPendingBookings()));
// Releases rain_hold bookings after 100mm rain and re-runs assignment.
router.post("/queue/rain", (_req, res) => res.json(releaseRainAndReassign()));

// Lists jobs enriched with farmer, machine, and operator names for the Jobs tab.
router.get("/jobs", (_req, res) => {
  const out = getJobs().map((j) => {
    const bk = findBookingById(j.booking_id);
    const f = bk ? findFarmerById(bk.farmer_id) : null;
    const m = findMachineById(j.machine_id);
    return { ...j, farmer_name: f?.name || "Unknown", machine_code: m?.code || "?", machine_type: m?.type || bk?.machine_type, planned_acres: bk?.acres || 0 };
  });
  res.json(out);
});

// Marks a job started with the machine's opening hour meter reading.
router.post("/jobs/:id/start", (req, res) => {
  const job = findJobById(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  const m = findMachineById(job.machine_id);
  res.json(updateJob(job.id, { status: "started", start_meter: Number(req.body.start_meter ?? m?.engine_hours ?? 0) }));
});

// Closes a job (OTP 123456), checks >2x anomaly, seals hash chain, bills 0% GST, and auto-offers straw reaper after harvest.
router.post("/jobs/:id/close", (req, res) => {
  const job = findJobById(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  if (String(req.body.otp) !== "123456") return res.status(400).json({ error: "Invalid OTP (use 123456)" });
  if (!req.body.farmer_confirmed) return res.status(400).json({ error: "Farmer confirmation checkbox required" });

  const start_meter = Number(job.start_meter ?? 0);
  const end_meter = Number(req.body.end_meter);
  const acres_done = Number(req.body.acres_done);
  const diesel_litres = Number(req.body.diesel_litres);
  if (end_meter < start_meter || acres_done <= 0) return res.status(400).json({ error: "Invalid meter or acres" });

  // Compute fleet average ratios from already-closed jobs for anomaly flagging (>2x).
  const closed = getJobs().filter((j) => j.status === "closed" && j.acres_done > 0);
  const avgDieselPerAcre = closed.length ? closed.reduce((s, j) => s + j.diesel_litres / j.acres_done, 0) / closed.length : 3.8;
  const avgHrsPerAcre = closed.length ? closed.reduce((s, j) => s + (j.end_meter - j.start_meter) / j.acres_done, 0) / closed.length : 0.8;
  const hrs = +(end_meter - start_meter).toFixed(2);
  const reasons = [];
  if (diesel_litres / acres_done > avgDieselPerAcre * 2) reasons.push(`diesel ${(diesel_litres / acres_done / avgDieselPerAcre).toFixed(1)}x expected`);
  if (hrs / acres_done > avgHrsPerAcre * 2) reasons.push(`hours ${(hrs / acres_done / avgHrsPerAcre).toFixed(1)}x expected`);

  const sealedList = getJobs().filter((j) => j.record_hash);
  const prevHash = sealedList.length ? sealedList[sealedList.length - 1].record_hash : null;
  const sealed = sealJob({ ...job, status: "closed", start_meter, end_meter, acres_done, diesel_litres, photo_name: req.body.photo_name || "job_photo.jpg", farmer_confirmed: true, flagged: reasons.length > 0, flag_reason: reasons.join("; ") || null }, prevHash);
  updateJob(job.id, sealed);
  updateMachine(job.machine_id, { engine_hours: Math.max(findMachineById(job.machine_id)?.engine_hours || 0, end_meter) });
  const bk = updateBooking(job.booking_id, { status: "completed" });
  const m = findMachineById(job.machine_id);
  const rate = getEffectiveRate(bk);
  const qty = m?.rate_unit === "hour" ? hrs : acres_done;
  const total = Math.round(qty * rate);
  const inv = addInvoice({ job_id: job.id, loan_id: null, farmer_id: bk.farmer_id, village_id: bk.village_id, items: [{ label: `${m?.name || bk.machine_type} (${qty} ${m?.rate_unit || "unit"} x Rs ${rate}, no GST)`, amount: total }], total, paid: false });

  let straw_offer = null;
  if (m?.type === "combine_harvester") {
    const sb = addBooking({ farmer_id: bk.farmer_id, village_id: bk.village_id, machine_type: "straw_reaper", acres: acres_done, crop: bk.crop, needed_date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), status: "pending", group_name: bk.group_name, source: "auto_offer" });
    straw_offer = { booking_id: sb.id, message: `Offer sent: straw-reaper booking auto-created for ${acres_done} acres.` };
  }
  res.json({ job: sealed, invoice: inv, straw_offer });
});

// Verifies the entire job SHA-256 hash chain and ECDSA signatures (GREEN or RED).
router.get("/trust/verify", (_req, res) => res.json(verifyChain(getJobs())));

// Hidden dev route to silently alter a closed job so we can demo tamper detection turning RED.
router.post("/dev/tamper/:jobId", (req, res) => {
  const job = findJobById(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Job not found" });
  const edited = updateJob(job.id, { diesel_litres: (job.diesel_litres || 10) + 15 });
  res.json({ tampered: true, job_id: edited.id, new_diesel_litres: edited.diesel_litres });
});

// Returns tool board showing who holds each tool and who is overdue.
router.get("/tools", (_req, res) => {
  const now = Date.now();
  const board = getTools().map((t) => {
    const loan = findOpenLoanForTool(t.id);
    const farmer = loan ? findFarmerById(loan.farmer_id) : null;
    const lateDays = loan && now > new Date(loan.due_at).getTime() ? Math.ceil((now - new Date(loan.due_at).getTime()) / 86400000) : 0;
    return { ...t, active_loan: loan ? { ...loan, farmer_name: farmer?.name || "Unknown", late_days: lateDays } : null };
  });
  res.json({ tools: board, loans: getToolLoans() });
});

// Checks out a small tool with a Rs 1000 deposit.
router.post("/tools/:id/checkout", (req, res) => {
  const tool = findToolById(req.params.id);
  const farmer = findFarmerById(req.body.farmer_id);
  if (!tool || !farmer) return res.status(404).json({ error: "Tool or farmer not found" });
  if (tool.status !== "available") return res.status(409).json({ error: "Tool already loaned" });
  const days = Math.max(1, Number(req.body.days || 1));
  const out_at = new Date().toISOString();
  const due_at = new Date(Date.now() + days * 86400000).toISOString();
  const loan = addToolLoan({ tool_id: tool.id, farmer_id: farmer.id, out_at, due_at, returned_at: null, condition_out: "ok", condition_in: null, damage_charge: 0, late_fee: 0, deposit_refund: TOOL_DEPOSIT });
  updateTool(tool.id, { status: "loaned" });
  res.status(201).json(loan);
});

// Checks in a tool, calculates Rs 300/late day + damage charge, and computes remaining deposit.
router.post("/tools/:id/checkin", (req, res) => {
  const tool = findToolById(req.params.id);
  const loan = tool ? findOpenLoanForTool(tool.id) : null;
  if (!tool || !loan) return res.status(404).json({ error: "No open loan for tool" });
  const returnedAt = req.body.returned_at || new Date().toISOString();
  const s = calcToolSettlement(loan, returnedAt, req.body.damage_charge);
  const updated = updateToolLoan(loan.id, { returned_at: returnedAt, condition_in: req.body.condition_in || "ok", damage_charge: s.damage_charge, late_fee: s.late_fee, deposit_refund: s.deposit_refund });
  updateTool(tool.id, { status: req.body.condition_in === "damaged" ? "damaged" : "available" });
  if (s.late_fee + s.damage_charge > 0) {
    addInvoice({ job_id: null, loan_id: loan.id, farmer_id: loan.farmer_id, village_id: findFarmerById(loan.farmer_id)?.village_id, items: [{ label: `Tool ${tool.code} late/damage`, amount: s.late_fee + s.damage_charge }], total: s.late_fee + s.damage_charge, paid: false });
  }
  res.json({ ...updated, late_days: s.lateDays });
});

// Marks a machine broken, frees upcoming bookings, re-runs queue, and returns a Hindi notice.
router.post("/machines/:id/broken", (req, res) => {
  const result = markMachineBroken(req.params.id);
  if (!result) return res.status(404).json({ error: "Machine not found" });
  res.json(result);
});

// Records a cash, UPI, or deferred payment and marks the invoice paid if covered.
router.post("/payments", (req, res) => {
  const inv = getInvoices().find((i) => i.id === req.body.invoice_id);
  if (!inv) return res.status(404).json({ error: "Invoice not found" });
  const mode = req.body.mode || "cash";
  const amount = Number(req.body.amount ?? inv.total);
  const pay = addPayment({ invoice_id: inv.id, mode, amount });
  if (mode !== "deferred") {
    const paidSum = getPayments().filter((p) => p.invoice_id === inv.id && p.mode !== "deferred").reduce((s, p) => s + p.amount, 0);
    if (paidSum >= inv.total) updateInvoice(inv.id, { paid: true });
  }
  res.status(201).json(pay);
});

// Aggregates income per machine, idle machines, village dues, operator pay, and farmer bills (no GST).
router.get("/owner/summary", (_req, res) => {
  const jobs = getJobs().filter((j) => j.status === "closed");
  const invoices = getInvoices();
  const incomeByMachine = getMachines().map((m) => {
    const mJobs = jobs.filter((j) => j.machine_id === m.id);
    const income = invoices.filter((i) => mJobs.some((j) => j.id === i.job_id)).reduce((s, i) => s + i.total, 0);
    return { id: m.id, code: m.code, name: m.name, type: m.type, jobs_count: mJobs.length, income };
  });
  const idleMachines = incomeByMachine.filter((m) => m.jobs_count === 0);
  const duesMap = {};
  invoices.filter((i) => !i.paid).forEach((i) => {
    const vname = findVillageById(i.village_id)?.name || "Unknown";
    duesMap[vname] = (duesMap[vname] || 0) + i.total;
  });
  const duesByVillage = Object.entries(duesMap).map(([village, due]) => ({ village, due }));
  const operatorPay = getOperators().map((o) => {
    const hours = +jobs.filter((j) => j.operator_id === o.id).reduce((s, j) => s + ((j.end_meter || 0) - (j.start_meter || 0)), 0).toFixed(2);
    return { id: o.id, name: o.name, hours, pay: Math.round(hours * 150) };
  });
  const farmerBills = getFarmers().map((f) => {
    const fInvoices = invoices.filter((i) => i.farmer_id === f.id);
    const lines = fInvoices.map((inv) => {
      const j = jobs.find((x) => x.id === inv.job_id);
      return { invoice_id: inv.id, items: inv.items, acres: j?.acres_done || 0, hours: j ? +(j.end_meter - j.start_meter).toFixed(2) : 0, total: inv.total, paid: inv.paid };
    });
    return { farmer_id: f.id, farmer_name: f.name, total: fInvoices.reduce((s, i) => s + i.total, 0), bills: lines };
  }).filter((x) => x.bills.length > 0);
  res.json({ incomeByMachine, idleMachines, duesByVillage, operatorPay, financeItems: getFinanceItems(), farmerBills, unpaidInvoices: invoices.filter((i) => !i.paid) });
});
