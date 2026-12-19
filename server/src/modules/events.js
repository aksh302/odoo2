import { EventEmitter } from "node:events";
import { DEFAULT_TENANT_ID, query } from "../db.js";

// In-process bus wakes local consumers immediately without needing Redis.
export const bus = new EventEmitter();

// Persists an event to the Postgres outbox table and emits it locally for low-latency handling.
export async function emitEvent(topic, payload = {}, client = null) {
  const exec = client ? client.query.bind(client) : query;
  const { rows } = await exec(
    `INSERT INTO events(tenant_id, topic, payload, status) VALUES ($1,$2,$3,'pending') RETURNING *`,
    [DEFAULT_TENANT_ID, topic, payload]
  );
  bus.emit(topic, rows[0]);
  return rows[0];
}

// Logs a mock Hindi WhatsApp/SMS notification into the notifications table for chat-bubble display.
export async function logNotification({ farmer_id = null, phone = null, channel = "whatsapp", message }) {
  const { rows } = await query(
    `INSERT INTO notifications(tenant_id, farmer_id, phone, channel, message, status)
     VALUES ($1,$2,$3,$4,$5,'sent') RETURNING *`,
    [DEFAULT_TENANT_ID, farmer_id, phone, channel, message]
  );
  return rows[0];
}
