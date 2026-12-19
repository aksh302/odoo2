import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const isTest = process.argv.includes("--test");
const targetDb = isTest ? (process.env.PG_TEST_DATABASE || "dharti_test") : (process.env.PG_DATABASE || "dharti");
const appUser = process.env.PG_APP_USER || "dharti_app";
const appPass = process.env.PG_APP_PASSWORD || "dharti_app_pass";

// Creates the target database if it does not exist yet on local Postgres 16.
async function ensureDatabase(dbName) {
  const sysClient = new pg.Client({
    host: process.env.PG_HOST || "localhost",
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_ADMIN_USER || "postgres",
    password: process.env.PG_ADMIN_PASSWORD,
    database: "postgres",
  });
  await sysClient.connect();
  try {
    const exists = await sysClient.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (exists.rowCount === 0) {
      await sysClient.query(`CREATE DATABASE "${dbName.replace(/"/g, "")}"`);
      console.log(`Created database ${dbName}`);
    }
  } finally {
    await sysClient.end();
  }
}

// Applies numbered SQL migrations once and locks down audit_log to INSERT+SELECT for dharti_app.
async function migrate() {
  if (!process.env.PG_ADMIN_PASSWORD) {
    throw new Error("Missing PG_ADMIN_PASSWORD in server/.env. Copy server/.env.example to server/.env and set your Postgres password.");
  }
  await ensureDatabase(targetDb);

  const client = new pg.Client({
    host: process.env.PG_HOST || "localhost",
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_ADMIN_USER || "postgres",
    password: process.env.PG_ADMIN_PASSWORD,
    database: targetDb,
  });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const migDir = path.join(__dirname, "migrations");
    const files = fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      const seen = await client.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [file]);
      if (seen.rowCount > 0) {
        console.log(`Skip already-applied ${file}`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`Applied ${file} on ${targetDb}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    // Create/refresh restricted app role and enforce INSERT+SELECT only on audit_log.
    const safeUser = appUser.replace(/"/g, "");
    const safePass = appPass.replace(/'/g, "''");
    const roleCheck = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [appUser]);
    if (roleCheck.rowCount === 0) {
      await client.query(`CREATE ROLE "${safeUser}" LOGIN PASSWORD '${safePass}'`);
    }
    await client.query(`GRANT CONNECT ON DATABASE "${targetDb.replace(/"/g, "")}" TO "${safeUser}"`);
    await client.query(`GRANT USAGE ON SCHEMA public TO "${safeUser}"`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${safeUser}"`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${safeUser}"`);
    await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM "${safeUser}"`);
    await client.query(`GRANT SELECT, INSERT ON TABLE audit_log TO "${safeUser}"`);
    console.log(`Migrations complete on ${targetDb}. Role ${appUser} is INSERT+SELECT only on audit_log.`);
  } finally {
    await client.end();
  }
}

migrate().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
