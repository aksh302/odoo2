import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

export const DEFAULT_TENANT_ID = process.env.DEFAULT_TENANT_ID || "00000000-0000-0000-0000-000000000001";
const USE_TEST = process.env.NODE_ENV === "test";
const DB_NAME = USE_TEST
  ? (process.env.PG_TEST_DATABASE || "dharti_test")
  : (process.env.PG_DATABASE || "dharti");

// Builds a pg connection config for either the restricted app role or the admin setup role.
export function makePgConfig({ admin = false, database = DB_NAME } = {}) {
  return {
    host: process.env.PG_HOST || "localhost",
    port: Number(process.env.PG_PORT || 5432),
    user: admin ? (process.env.PG_ADMIN_USER || "postgres") : (process.env.PG_APP_USER || "dharti_app"),
    password: admin ? process.env.PG_ADMIN_PASSWORD : (process.env.PG_APP_PASSWORD || "dharti_app_pass"),
    database,
    max: 10,
  };
}

// App pool uses restricted dharti_app role so API code can NEVER update or delete audit_log.
export const pool = new pg.Pool(makePgConfig({ admin: false }));

// Runs a parameterised SQL query against the app pool.
export function query(text, params = []) {
  return pool.query(text, params);
}

// Runs multiple statements inside a single atomic DB transaction.
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Closes the app pool cleanly when scripts or tests finish.
export async function closePool() {
  await pool.end();
}
