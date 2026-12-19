import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";
import { appendAudit } from "./audit.js";
import { emitEvent } from "./events.js";
import { getDistrictFactor } from "./farmers.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const MACHINE_HI = {
  tractor_rotavator: "ट्रैक्टर + रोटावेटर",
  seed_drill: "सीड ड्रिल",
  combine_harvester: "कंबाइन हार्वेस्टर",
  straw_reaper: "स्ट्रॉ रीपर",
};

// Formats a friendly Hindi booking confirmation stored in the notifications table.
export function hindiConfirmation(farmerName, machineType, acres, neededDate) {
  return `नमस्ते ${farmerName}, आपकी ${MACHINE_HI[machineType] || machineType} बुकिंग (${acres} एकड़, ${neededDate}) दर्ज हुई। मशीन किराए पर कोई GST नहीं है। - धरती एग्री रेंटल्स, इंदौर`;
}

export const intakeRouter = Router();

const bookingSchema = z.object({
  farmer_id: z.string().uuid().optional(),
  farmer_ids: z.array(z.string().uuid()).optional(),
  village_id: z.string().uuid().optional(),
  field_id: z.string().uuid().optional(),
  group_name: z.string().optional(),
  machine_type: z.enum(["tractor_rotavator", "seed_drill", "combine_harvester", "straw_reaper"]).default("tractor_rotavator"),
  bigha: z.number().positive().optional(),
  acres: z.number().positive().optional(),
  crop: z.string().default("soybean"),
  needed_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  channel: z.enum(["web", "whatsapp"]).default("web"),
});

// Lists bookings with farmer, village, and group info.
intakeRouter.get("/bookings", async (req, res) => {
  const status = req.query.status ? String(req.query.status) : null;
  const params = status ? [status] : [];
  const where = status ? "WHERE b.status = $1" : "";
  const { rows } = await query(
    `SELECT b.*, f.name AS farmer_name, v.name AS village_name, g.name AS group_name
     FROM bookings b
     JOIN farmers f ON f.id = b.farmer_id
     JOIN villages v ON v.id = b.village_id
     LEFT JOIN groups g ON g.id = b.group_id
     ${where}
     ORDER BY b.created_at DESC`,
    params
  );
  res.json(rows);
});

// Creates a single or sarpanch/group bulk booking, converts bigha->acres, and emits booking.created.
intakeRouter.post("/bookings", async (req, res) => {
  const parsed = bookingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  const data = parsed.data;
  const ids = data.farmer_ids?.length ? data.farmer_ids : data.farmer_id ? [data.farmer_id] : [];
  if (!ids.length) return res.status(400).json({ error: "farmer_id or farmer_ids required" });

  let groupId = null;
  if (data.group_name) {
    const g = await query(
      `INSERT INTO groups(tenant_id, name, agreed_rate, machine_type)
       VALUES ($1,$2,900,$3) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id, agreed_rate`,
      [DEFAULT_TENANT_ID, data.group_name, data.machine_type]
    );
    groupId = g.rows[0].id;
  }

  const created = [];
  for (const fid of ids) {
    const fRes = await query("SELECT * FROM farmers WHERE id = $1", [fid]);
    const farmer = fRes.rows[0];
    if (!farmer) continue;
    const vid = data.village_id || farmer.village_id;
    const acres = data.bigha
      ? +(data.bigha * (await getDistrictFactor(farmer.district))).toFixed(3)
      : data.acres || 2.5;
    const estHrs = Math.max(1, +(acres * 0.75).toFixed(1));
    const gid = groupId || farmer.group_id;
    let agreedRate = null;
    if (gid) {
      const gRow = (await query("SELECT agreed_rate FROM groups WHERE id = $1", [gid])).rows[0];
      agreedRate = gRow?.agreed_rate ?? null;
    }
    const { rows } = await query(
      `INSERT INTO bookings(tenant_id, farmer_id, field_id, village_id, group_id, machine_type, acres, crop, needed_date, estimated_hours, status, channel, agreed_rate)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12) RETURNING *`,
      [DEFAULT_TENANT_ID, farmer.id, data.field_id || null, vid, gid, data.machine_type, acres, data.crop, data.needed_date, estHrs, data.channel, agreedRate]
    );
    const bk = rows[0];
    const msg = hindiConfirmation(farmer.name, bk.machine_type, bk.acres, data.needed_date);
    await emitEvent("booking.created", { booking_id: bk.id, farmer_id: farmer.id, phone: farmer.phone, message: msg });
    await appendAudit(req.user?.phone || farmer.phone, "booking_created", "booking", bk.id, { machine_type: bk.machine_type, acres: Number(bk.acres) });
    created.push({ ...bk, confirmation_hi: msg });
  }
  res.status(201).json(created.length === 1 ? created[0] : { count: created.length, bookings: created });
});

// Simulates an IVR missed call by creating a draft booking and emitting booking.created.
intakeRouter.post("/intake/missed-call", async (req, res) => {
  const parsed = z.object({
    phone: z.string().min(8).max(20),
    machine_type: z.enum(["tractor_rotavator", "seed_drill", "combine_harvester", "straw_reaper"]).default("tractor_rotavator"),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });

  let fRes = await query("SELECT * FROM farmers WHERE phone = $1", [parsed.data.phone]);
  let farmer = fRes.rows[0];
  if (!farmer) {
    const v = (await query("SELECT id FROM villages LIMIT 1")).rows[0];
    farmer = (await query(
      `INSERT INTO farmers(tenant_id, village_id, name, phone) VALUES ($1,$2,$3,$4) RETURNING *`,
      [DEFAULT_TENANT_ID, v.id, `Kisan ${parsed.data.phone.slice(-4)}`, parsed.data.phone]
    )).rows[0];
  }
  const needed = new Date().toISOString().slice(0, 10);
  const { rows } = await query(
    `INSERT INTO bookings(tenant_id, farmer_id, village_id, machine_type, acres, crop, needed_date, status, channel)
     VALUES ($1,$2,$3,$4,2.5,'soybean',$5,'draft','missed_call') RETURNING *`,
    [DEFAULT_TENANT_ID, farmer.id, farmer.village_id, parsed.data.machine_type, needed]
  );
  const bk = rows[0];
  const msg = hindiConfirmation(farmer.name, bk.machine_type, 2.5, needed);
  await emitEvent("booking.created", { booking_id: bk.id, farmer_id: farmer.id, phone: farmer.phone, channel: "ivr", message: msg });
  res.status(201).json({ ...bk, farmer_name: farmer.name, confirmation_hi: msg });
});

// Simulates voice-note booking (TODO: replace stub transcript with OpenAI Whisper / Bhashini ASR).
intakeRouter.post("/intake/voice", upload.single("audio"), async (req, res) => {
  const phone = String(req.body?.phone || "9826001000");
  const filename = req.file?.originalname || "voice_note.webm";
  // TODO: Send req.file.buffer to Whisper/Bhashini for real Hindi/Malwi transcription.
  const transcript = `Namaste, mujhe kal 4 bigha ke liye tractor rotavator chahiye (${filename})`;
  const fRes = await query("SELECT * FROM farmers WHERE phone = $1", [phone]);
  const farmer = fRes.rows[0] || (await query("SELECT * FROM farmers LIMIT 1")).rows[0];
  const acres = +(4 * (await getDistrictFactor(farmer.district))).toFixed(2);
  const needed = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { rows } = await query(
    `INSERT INTO bookings(tenant_id, farmer_id, village_id, machine_type, acres, crop, needed_date, status, channel, transcript)
     VALUES ($1,$2,$3,'tractor_rotavator',$4,'soybean',$5,'draft','voice',$6) RETURNING *`,
    [DEFAULT_TENANT_ID, farmer.id, farmer.village_id, acres, needed, transcript]
  );
  const msg = hindiConfirmation(farmer.name, "tractor_rotavator", acres, needed);
  await emitEvent("booking.created", { booking_id: rows[0].id, farmer_id: farmer.id, phone: farmer.phone, channel: "whatsapp", message: msg });
  res.status(201).json({ ...rows[0], transcript, confirmation_hi: msg, note: "Whisper transcription is a stub TODO" });
});

// Lists stored mock WhatsApp/SMS/IVR notifications for the chat-bubble log page.
intakeRouter.get("/notifications", async (_req, res) => {
  const { rows } = await query(
    `SELECT n.*, f.name AS farmer_name FROM notifications n LEFT JOIN farmers f ON f.id = n.farmer_id ORDER BY n.created_at DESC LIMIT 100`
  );
  res.json(rows);
});
