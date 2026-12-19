import { openDB } from "idb";
import { api } from "./api.js";

const DB_NAME = "dharti-offline-db";
const STORE = "job_close_queue";

// Opens the local IndexedDB database used for offline operator job closes.
function getDb() {
  return openDB(DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "client_uuid" });
      }
    },
  });
}

// Saves a job close payload offline with an idempotent client UUID so retries never duplicate.
export async function queueOfflineJobClose(jobId, payload) {
  const db = await getDb();
  const item = {
    client_uuid: payload.client_uuid || crypto.randomUUID(),
    job_id: jobId,
    payload,
    queued_at: new Date().toISOString(),
  };
  await db.put(STORE, item);
  return item;
}

// Lists all offline job-close items currently waiting to sync.
export async function getOfflineQueue() {
  const db = await getDb();
  return db.getAll(STORE);
}

// Replays every queued offline job close against the server when back online.
export async function flushOfflineQueue() {
  const db = await getDb();
  const items = await db.getAll(STORE);
  let synced = 0;
  for (const item of items) {
    try {
      await api.closeJob(item.job_id, { ...item.payload, client_uuid: item.client_uuid });
      await db.delete(STORE, item.client_uuid);
      synced++;
    } catch {
      // Stop on first network failure and keep remaining items safely queued.
      break;
    }
  }
  return { synced, remaining: (await db.getAll(STORE)).length };
}
