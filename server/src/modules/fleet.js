import { Router } from "express";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit } from "./audit.js";
import { emitEvent } from "./events.js";

export const fleetRouter = Router();

// Lists machines with service-due warning when engine_hours >= service_due_hours.
fleetRouter.get("/machines", async (_req, res) => {
  const { rows } = await query(
    `SELECT m.*, v.name AS village_name, (m.engine_hours >= m.service_due_hours) AS service_due
     FROM machines m LEFT JOIN villages v ON v.id = m.village_id
     ORDER BY m.code ASC`
  );
  res.json(rows);
});

// Lists operators and their leave dates for fleet planning.
fleetRouter.get("/operators", async (_req, res) => {
  const { rows } = await query("SELECT id, name, phone, skills, unavailable_dates, hourly_rate::float, is_active, public_key FROM operators ORDER BY name ASC");
  res.json(rows);
});

// Lists spare parts with reorder alerts.
fleetRouter.get("/parts", async (_req, res) => {
  const { rows } = await query("SELECT *, (stock <= reorder_level) AS low_stock FROM parts ORDER BY name ASC");
  res.json(rows);
});

// Updates spare part stock level for mechanic restocks.
fleetRouter.patch("/parts/:id", async (req, res) => {
  const parsed = z.object({ stock: z.number().int().min(0) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const { rows } = await query("UPDATE parts SET stock = $1 WHERE id = $2 RETURNING *, (stock <= reorder_level) AS low_stock", [parsed.data.stock, req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: "Part not found" });
  res.json(rows[0]);
});

// Logs a machine service record and pushes the next service_due_hours window forward.
fleetRouter.post("/machines/:id/service", async (req, res) => {
  const parsed = z.object({ description: z.string().min(2), cost: z.number().min(0) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const m = (await query("SELECT * FROM machines WHERE id = $1", [req.params.id])).rows[0];
  if (!m) return res.status(404).json({ error: "Machine not found" });
  const log = (await query(
    `INSERT INTO service_log(tenant_id, machine_id, description, cost, engine_hours_at_service)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [DEFAULT_TENANT_ID, m.id, parsed.data.description, parsed.data.cost, m.engine_hours]
  )).rows[0];
  await query("UPDATE machines SET service_due_hours = engine_hours + 250, status = 'available' WHERE id = $1", [m.id]);
  await appendAudit(req.user?.phone || "mechanic", "machine_serviced", "machine", m.id, parsed.data);
  res.status(201).json(log);
});

// Updates machine status; marking broken emits machine.broken to un-assign, re-solve, and notify farmers.
fleetRouter.patch("/machines/:id/status", async (req, res) => {
  const parsed = z.object({ status: z.enum(["available", "busy", "maintenance", "broken"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const m = (await query("UPDATE machines SET status = $1 WHERE id = $2 RETURNING *", [parsed.data.status, req.params.id])).rows[0];
  if (!m) return res.status(404).json({ error: "Machine not found" });
  await appendAudit(req.user?.phone || "staff", "machine_status", "machine", m.id, { code: m.code, status: m.status });
  if (m.status === "broken") {
    await emitEvent("machine.broken", { machine_id: m.id, machine_code: m.code });
  }
  res.json(m);
});
