import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit, sha256 } from "./audit.js";
import { emitEvent } from "./events.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// Calculates late fee (Rs300/day), damage deduction, and deposit refund from Rs1000 deposit.
export function calculateToolReturn({ deposit = 1000, lateFeePerDay = 300, dueAt, returnedAt, damageCharge = 0 }) {
  const lateMs = new Date(returnedAt).getTime() - new Date(dueAt).getTime();
  const late_days = lateMs > 0 ? Math.ceil(lateMs / 86400000) : 0;
  const late_fee = late_days * lateFeePerDay;
  const damage = Math.max(0, Number(damageCharge) || 0);
  const deposit_refund = Math.max(0, Number(deposit) - late_fee - damage);
  return { late_days, late_fee, damage_charge: damage, deposit_refund };
}

export const toolsRouter = Router();

// Returns the "who has what / who is late" tools board.
toolsRouter.get("/tools/board", async (_req, res) => {
  const { rows } = await query(
    `SELECT t.*, l.id AS loan_id, l.farmer_id, l.out_at, l.due_at, l.condition_out,
            f.name AS borrower_name, v.name AS borrower_village,
            GREATEST(0, CEIL(EXTRACT(EPOCH FROM (now() - l.due_at)) / 86400.0))::int AS late_days
     FROM tools t
     LEFT JOIN tool_loans l ON l.tool_id = t.id AND l.status = 'out'
     LEFT JOIN farmers f ON f.id = l.farmer_id
     LEFT JOIN villages v ON v.id = f.village_id
     ORDER BY t.code ASC`
  );
  res.json({ tools: rows });
});

// Checks out a tool with optional condition photo hash and holds the Rs1000 deposit.
toolsRouter.post("/tools/:id/checkout", upload.single("photo"), async (req, res) => {
  const parsed = z.object({ farmer_id: z.string().uuid(), days: z.coerce.number().int().min(1).default(1), condition_out: z.string().default("ok") }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const t = (await query("SELECT * FROM tools WHERE id = $1", [req.params.id])).rows[0];
  if (!t) return res.status(404).json({ error: "Tool not found" });
  if (t.status !== "available") return res.status(409).json({ error: `Tool unavailable (${t.status})` });

  const photoSha = req.file ? sha256(req.file.buffer) : null;
  const dueAt = new Date(Date.now() + parsed.data.days * 86400000).toISOString();
  const loan = (await query(
    `INSERT INTO tool_loans(tenant_id, tool_id, farmer_id, due_at, condition_out, photo_out_sha256, status)
     VALUES ($1,$2,$3,$4,$5,$6,'out') RETURNING *`,
    [DEFAULT_TENANT_ID, t.id, parsed.data.farmer_id, dueAt, parsed.data.condition_out, photoSha]
  )).rows[0];
  await query("UPDATE tools SET status = 'loaned' WHERE id = $1", [t.id]);
  await appendAudit(req.user?.phone || "staff", "tool_checked_out", "tool_loan", loan.id, { tool: t.code, deposit: Number(t.deposit) });
  res.status(201).json(loan);
});

// Checks in a tool, calculates Rs300/late day + damage charge, and emits tool.returned.
toolsRouter.post("/tools/:id/checkin", upload.single("photo"), async (req, res) => {
  const parsed = z.object({ condition_in: z.enum(["ok", "damaged"]).default("ok"), damage_charge: z.coerce.number().min(0).default(0) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const t = (await query("SELECT * FROM tools WHERE id = $1", [req.params.id])).rows[0];
  const loan = (await query("SELECT * FROM tool_loans WHERE tool_id = $1 AND status = 'out' ORDER BY out_at DESC LIMIT 1", [req.params.id])).rows[0];
  if (!t || !loan) return res.status(404).json({ error: "No open loan for tool" });

  const returnedAt = req.body.returned_at || new Date().toISOString();
  const calc = calculateToolReturn({ deposit: t.deposit, lateFeePerDay: t.late_fee_per_day, dueAt: loan.due_at, returnedAt, damageCharge: parsed.data.damage_charge });
  const photoSha = req.file ? sha256(req.file.buffer) : null;
  const updated = (await query(
    `UPDATE tool_loans SET returned_at=$1, condition_in=$2, photo_in_sha256=$3, late_fee=$4, damage_charge=$5, deposit_refund=$6, status='returned'
     WHERE id=$7 RETURNING *`,
    [returnedAt, parsed.data.condition_in, photoSha, calc.late_fee, calc.damage_charge, calc.deposit_refund, loan.id]
  )).rows[0];
  await query("UPDATE tools SET status=$1, condition=$2 WHERE id=$3", [parsed.data.condition_in === "damaged" ? "damaged" : "available", parsed.data.condition_in, t.id]);
  await emitEvent("tool.returned", { loan_id: loan.id, farmer_id: loan.farmer_id, late_fee: calc.late_fee, damage_charge: calc.damage_charge, tool_code: t.code });
  await appendAudit(req.user?.phone || "staff", "tool_checked_in", "tool_loan", loan.id, calc);
  res.json({ ...updated, late_days: calc.late_days });
});
