import { DEFAULT_TENANT_ID, query } from "./db.js";
import { anchorJobHash } from "./modules/chain-client.js";
import { logNotification } from "./modules/events.js";
import { computePassportStats } from "./modules/passport.js";
import { runScheduler } from "./modules/scheduler.js";

// Handles each outbox event topic (notifications, billing, anchoring, passport update, straw-reaper offer).
async function handleEvent(ev) {
  const p = ev.payload || {};
  if (ev.topic === "booking.created") {
    await logNotification({ farmer_id: p.farmer_id, phone: p.phone, channel: p.channel || "whatsapp", message: p.message });
    return;
  }
  if (ev.topic === "rain.detected") {
    await logNotification({ channel: "system", message: `बारिश अलर्ट (${p.rainfall_mm} mm): ${p.released_bookings} बुकिंग री-शेड्यूल की गईं।` });
    return;
  }
  if (ev.topic === "machine.broken") {
    const asns = (await query(
      `SELECT a.id, a.booking_id, f.id AS farmer_id, f.name, f.phone
       FROM assignments a
       JOIN bookings b ON b.id = a.booking_id
       JOIN farmers f ON f.id = b.farmer_id
       WHERE a.machine_id = $1 AND a.status = 'scheduled'`,
      [p.machine_id]
    )).rows;
    for (const a of asns) {
      await query("UPDATE assignments SET status = 'cancelled' WHERE id = $1", [a.id]);
      await query("UPDATE bookings SET status = 'pending', priority = LEAST(priority, 50) WHERE id = $1", [a.booking_id]);
      await logNotification({
        farmer_id: a.farmer_id,
        phone: a.phone,
        channel: "sms",
        message: `नमस्ते ${a.name}, मशीन ${p.machine_code} खराब होने के कारण आपकी बुकिंग प्राथमिकता के साथ री-शेड्यूल की जा रही है। - धरती एग्री रेंटल्स`,
      });
    }
    await runScheduler({ actor: "worker_machine_broken" });
    return;
  }
  if (ev.topic === "job.closed") {
    // 1. Billing consumer: generate 0%-GST invoice if not already created.
    const exists = await query("SELECT id FROM invoices WHERE job_id = $1", [p.job_id]);
    if (exists.rowCount === 0) {
      const qty = p.rate_unit === "hour" ? Math.max(0.5, Number(p.hours || 1)) : Math.max(0.5, Number(p.acres_done || 1));
      const total = +(qty * Number(p.rate || 1000)).toFixed(2);
      const cnt = (await query("SELECT count(*)::int AS c FROM invoices")).rows[0].c;
      const inv = (await query(
        `INSERT INTO invoices(tenant_id, invoice_no, job_id, farmer_id, village_id, subtotal, gst_rate, gst_amount, total, status)
         VALUES ($1,$2,$3,$4,$5,$6,0,0,$6,'unpaid') RETURNING *`,
        [DEFAULT_TENANT_ID, `DH-${new Date().getFullYear()}-${String(cnt + 1).padStart(4, "0")}`, p.job_id, p.farmer_id, p.village_id, total]
      )).rows[0];
      await query(
        `INSERT INTO invoice_items(tenant_id, invoice_id, description, qty, unit, unit_price, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [DEFAULT_TENANT_ID, inv.id, `${p.machine_name} hire (No GST)`, qty, p.rate_unit || "unit", p.rate || 1000, total]
      );
    }
    // 2. Straw-reaper auto-offer after combine harvester jobs (MSP / Kisan Samman Nidhi compliance).
    if (p.machine_type === "combine_harvester") {
      const needed = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      await query(
        `INSERT INTO bookings(tenant_id, farmer_id, village_id, machine_type, acres, crop, needed_date, status, channel)
         VALUES ($1,$2,$3,'straw_reaper',$4,$5,$6,'pending','auto_offer')`,
        [DEFAULT_TENANT_ID, p.farmer_id, p.village_id, p.acres_done || 2, p.crop || "wheat", needed]
      );
      await logNotification({
        farmer_id: p.farmer_id,
        channel: "whatsapp",
        message: `ऑफर: पराली जलाने से बचें और अपनी किसान सम्मान निधि / MSP पात्रता सुरक्षित रखें। ${p.acres_done} एकड़ के लिए स्ट्रॉ रीपर बुकिंग तैयार है।`,
      });
    }
    // 3. Optional anchoring retry + passport trust-tier refresh.
    if (p.record_hash) {
      const anchor = await anchorJobHash(p.record_hash);
      if (anchor.tx_hash) await query("UPDATE jobs SET tx_hash = $1 WHERE id = $2", [anchor.tx_hash, p.job_id]);
    }
    const stats = await computePassportStats(p.farmer_id);
    if (stats) await query("UPDATE farmers SET trust_tier = $1 WHERE id = $2", [stats.tier, p.farmer_id]);
    return;
  }
  if (ev.topic === "invoice.paid") {
    const stats = await computePassportStats(p.farmer_id);
    if (stats) await query("UPDATE farmers SET trust_tier = $1 WHERE id = $2", [stats.tier, p.farmer_id]);
    await logNotification({ farmer_id: p.farmer_id, channel: "whatsapp", message: `धन्यवाद! आपका ₹${p.total} का भुगतान प्राप्त हो गया है। आपका क्रेडिट पासपोर्ट अपडेट हो गया है।` });
    return;
  }
  if (ev.topic === "tool.returned") {
    const stats = await computePassportStats(p.farmer_id);
    if (stats) await query("UPDATE farmers SET trust_tier = $1 WHERE id = $2", [stats.tier, p.farmer_id]);
    if (p.late_fee + p.damage_charge > 0) {
      await logNotification({ farmer_id: p.farmer_id, channel: "sms", message: `टूल ${p.tool_code} वापसी: विलंब शुल्क ₹${p.late_fee}, क्षति शुल्क ₹${p.damage_charge}।` });
    }
  }
}

// Drains pending events from Postgres with retry up to 3 attempts (no Redis required).
export async function processPendingEvents(limit = 20) {
  const { rows } = await query(
    `SELECT * FROM events WHERE status = 'pending' AND attempts < 3 ORDER BY id ASC LIMIT $1`,
    [limit]
  );
  let processed = 0;
  for (const ev of rows) {
    await query("UPDATE events SET status = 'processing', attempts = attempts + 1 WHERE id = $1", [ev.id]);
    try {
      await handleEvent(ev);
      await query("UPDATE events SET status = 'done', processed_at = now(), last_error = NULL WHERE id = $1", [ev.id]);
      processed++;
    } catch (err) {
      const nextStatus = ev.attempts + 1 >= 3 ? "failed" : "pending";
      await query("UPDATE events SET status = $1, last_error = $2 WHERE id = $3", [nextStatus, err.message, ev.id]);
    }
  }
  return processed;
}

// Starts the background polling loop when run standalone (`node src/worker.js`).
if (process.argv[1]?.endsWith("worker.js")) {
  console.log("Dharti OS Postgres event worker started (polling every 1500ms)...");
  setInterval(() => {
    processPendingEvents().catch((err) => console.error("Worker error:", err.message));
  }, 1500);
}
