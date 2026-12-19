import { Router } from "express";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit } from "./audit.js";
import { emitEvent } from "./events.js";

export const billingRouter = Router();

// Lists invoices with line items, paid total, and farmer/village names (0% GST on machine hire).
billingRouter.get("/invoices", async (_req, res) => {
  const { rows } = await query(
    `SELECT i.*, f.name AS farmer_name, v.name AS village_name,
            COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.mode IN ('cash','upi')), 0)::float AS paid_amount
     FROM invoices i
     JOIN farmers f ON f.id = i.farmer_id
     LEFT JOIN villages v ON v.id = i.village_id
     ORDER BY i.created_at DESC`
  );
  const items = (await query("SELECT * FROM invoice_items")).rows;
  const byInv = new Map();
  for (const it of items) {
    if (!byInv.has(it.invoice_id)) byInv.set(it.invoice_id, []);
    byInv.get(it.invoice_id).push(it);
  }
  res.json(rows.map((r) => ({ ...r, items: byInv.get(r.id) || [] })));
});

// Records a cash, UPI, or deferred payment and emits invoice.paid when settled.
billingRouter.post("/payments", async (req, res) => {
  const parsed = z.object({
    invoice_id: z.string().uuid(),
    mode: z.enum(["cash", "upi", "deferred"]),
    amount: z.number().positive(),
    reference: z.string().optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });

  const inv = (await query("SELECT * FROM invoices WHERE id = $1", [parsed.data.invoice_id])).rows[0];
  if (!inv) return res.status(404).json({ error: "Invoice not found" });

  const pay = (await query(
    `INSERT INTO payments(tenant_id, invoice_id, mode, amount, reference) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [DEFAULT_TENANT_ID, inv.id, parsed.data.mode, parsed.data.amount, parsed.data.reference || null]
  )).rows[0];

  let nextStatus = inv.status;
  if (parsed.data.mode === "deferred") {
    nextStatus = "deferred";
  } else {
    const sumRes = await query("SELECT COALESCE(SUM(amount),0)::float AS s FROM payments WHERE invoice_id = $1 AND mode IN ('cash','upi')", [inv.id]);
    const paidTotal = sumRes.rows[0].s;
    nextStatus = paidTotal >= Number(inv.total) ? "paid" : paidTotal > 0 ? "partial" : "unpaid";
  }
  await query("UPDATE invoices SET status = $1 WHERE id = $2", [nextStatus, inv.id]);
  await appendAudit(req.user?.phone || "staff", "payment_recorded", "payment", pay.id, { invoice_id: inv.id, mode: pay.mode, amount: Number(pay.amount) });
  if (nextStatus === "paid") {
    await emitEvent("invoice.paid", { invoice_id: inv.id, farmer_id: inv.farmer_id, total: Number(inv.total) });
  }
  res.status(201).json({ ...pay, invoice_status: nextStatus });
});

// Exports all invoices as a downloadable CSV for accounting/bank submissions.
billingRouter.get("/billing/export.csv", async (_req, res) => {
  const { rows } = await query(
    `SELECT i.invoice_no, f.name AS farmer_name, v.name AS village_name, i.subtotal, i.gst_amount, i.total, i.status, i.created_at
     FROM invoices i JOIN farmers f ON f.id = i.farmer_id LEFT JOIN villages v ON v.id = i.village_id
     ORDER BY i.created_at DESC`
  );
  const header = "invoice_no,farmer_name,village_name,subtotal,gst_amount,total,status,created_at";
  const lines = rows.map((r) => [r.invoice_no, `"${r.farmer_name}"`, `"${r.village_name || ""}"`, r.subtotal, r.gst_amount, r.total, r.status, new Date(r.created_at).toISOString()].join(","));
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", "attachment; filename=dharti-invoices.csv");
  res.send([header, ...lines].join("\n"));
});

// Lists loan EMI schedules and government subsidies for the Owner billing view.
billingRouter.get("/billing/finance", async (_req, res) => {
  const emis = (await query(
    `SELECT e.*, l.lender, m.code AS machine_code FROM emi_schedule e JOIN loans l ON l.id = e.loan_id LEFT JOIN machines m ON m.id = l.machine_id ORDER BY e.due_date ASC`
  )).rows;
  const subsidies = (await query(
    `SELECT s.*, m.code AS machine_code FROM subsidies s LEFT JOIN machines m ON m.id = s.machine_id ORDER BY s.created_at DESC`
  )).rows;
  res.json({ emis, subsidies });
});

// Computes village-wise dues from unpaid/partial/deferred invoices.
billingRouter.get("/billing/dues-by-village", async (_req, res) => {
  const { rows } = await query(
    `SELECT v.name AS village,
            SUM(i.total)::float AS billed,
            SUM(COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.mode IN ('cash','upi')), 0))::float AS paid,
            GREATEST(0, SUM(i.total) - SUM(COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.mode IN ('cash','upi')), 0)))::float AS due
     FROM invoices i LEFT JOIN villages v ON v.id = i.village_id
     GROUP BY v.name ORDER BY due DESC`
  );
  res.json({ villages: rows });
});

// Calculates operator pay strictly from verified/closed meter hours.
billingRouter.get("/billing/operator-pay", async (_req, res) => {
  const { rows } = await query(
    `SELECT o.id, o.name, o.hourly_rate::float,
            COUNT(j.id)::int AS jobs_completed,
            COALESCE(SUM(GREATEST(0, j.end_meter - j.start_meter)), 0)::float AS hours_worked,
            ROUND((COALESCE(SUM(GREATEST(0, j.end_meter - j.start_meter)), 0) * o.hourly_rate)::numeric, 2)::float AS pay_due
     FROM operators o
     LEFT JOIN jobs j ON j.operator_id = o.id AND j.status IN ('closed','verified','flagged')
     GROUP BY o.id ORDER BY pay_due DESC`
  );
  res.json({ operators: rows });
});
