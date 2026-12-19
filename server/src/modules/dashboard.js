import { Router } from "express";
import { query } from "../db.js";

export const dashboardRouter = Router();

// Aggregates KPIs, per-machine P&L (income vs diesel+service+EMI), utilisation, idle list, and activity feed.
dashboardRouter.get("/dashboard/summary", async (_req, res) => {
  const pnlRes = await query(
    `SELECT m.id, m.code, m.name, m.type, m.status, m.engine_hours::float, m.service_due_hours::float,
            COUNT(DISTINCT j.id)::int AS jobs_completed,
            COALESCE(SUM(GREATEST(0, j.end_meter - j.start_meter)), 0)::float AS hours_worked,
            COALESCE((SELECT SUM(i.total) FROM invoices i JOIN jobs j2 ON j2.id = i.job_id WHERE j2.machine_id = m.id), 0)::float AS income,
            COALESCE((SELECT SUM(d.cost) FROM diesel_fills d WHERE d.machine_id = m.id), 0)::float AS diesel_cost,
            COALESCE((SELECT SUM(s.cost) FROM service_log s WHERE s.machine_id = m.id), 0)::float AS service_cost,
            COALESCE((SELECT SUM(e.amount) FROM emi_schedule e JOIN loans l ON l.id = e.loan_id WHERE l.machine_id = m.id AND e.paid = false), 0)::float AS emi_due
     FROM machines m
     LEFT JOIN jobs j ON j.machine_id = m.id AND j.status IN ('closed','verified','flagged')
     GROUP BY m.id ORDER BY m.code ASC`
  );
  const machines = pnlRes.rows.map((m) => {
    const totalCost = +(m.diesel_cost + m.service_cost).toFixed(2);
    return {
      ...m,
      total_cost: totalCost,
      net_profit: +(m.income - totalCost).toFixed(2),
      utilisation_pct: Math.min(100, +((m.hours_worked / 8) * 100).toFixed(1)),
      service_due: m.engine_hours >= m.service_due_hours,
    };
  });
  const duesRes = await query(
    `SELECT v.name AS village,
            GREATEST(0, SUM(i.total) - SUM(COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.mode IN ('cash','upi')), 0)))::float AS due
     FROM invoices i LEFT JOIN villages v ON v.id = i.village_id
     GROUP BY v.name ORDER BY due DESC`
  );
  const activity = (await query("SELECT id, actor, action, entity_type, entity_id, created_at FROM audit_log ORDER BY id DESC LIMIT 12")).rows;
  const totalIncome = +machines.reduce((s, m) => s + m.income, 0).toFixed(2);
  const totalDue = +duesRes.rows.reduce((s, d) => s + d.due, 0).toFixed(2);
  const idle = machines.filter((m) => m.status === "available" && m.jobs_completed === 0);
  const avgUtil = machines.length ? +(machines.reduce((s, m) => s + m.utilisation_pct, 0) / machines.length).toFixed(1) : 0;
  const flaggedJobs = (await query("SELECT count(*)::int AS c FROM jobs WHERE flagged = true")).rows[0].c;

  res.json({
    total_income: totalIncome,
    total_due: totalDue,
    avg_utilisation_pct: avgUtil,
    total_machines: machines.length,
    idle_machines: idle,
    flagged_jobs: flaggedJobs,
    income_per_machine: machines,
    dues_by_village: duesRes.rows,
    activity,
  });
});

// Provides a shareable read-only snapshot link payload without PII.
dashboardRouter.get("/dashboard/readonly-share", async (_req, res) => {
  const { rows } = await query(
    `SELECT count(*) FILTER (WHERE status IN ('closed','verified'))::int AS verified_jobs,
            COALESCE(SUM(acres_done),0)::float AS total_acres,
            count(*) FILTER (WHERE flagged = true)::int AS flagged_jobs
     FROM jobs`
  );
  const farmers = (await query("SELECT count(*)::int AS c FROM farmers")).rows[0].c;
  const machines = (await query("SELECT count(*)::int AS c FROM machines")).rows[0].c;
  res.json({ hub: "Dharti Agri Rentals, Indore", farmers, machines, ...rows[0], generated_at: new Date().toISOString() });
});
