import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { attachUser } from "./modules/auth.js";
import { authRouter } from "./modules/auth.js";
import { farmersRouter } from "./modules/farmers.js";
import { intakeRouter } from "./modules/intake.js";
import { schedulerRouter } from "./modules/scheduler.js";
import { jobsRouter } from "./modules/jobs.js";
import { toolsRouter } from "./modules/tools.js";
import { fleetRouter } from "./modules/fleet.js";
import { billingRouter } from "./modules/billing.js";
import { dashboardRouter } from "./modules/dashboard.js";
import { passportRouter } from "./modules/passport.js";
import { auditRouter } from "./modules/audit.js";
import { chainRouter } from "./modules/chain-client.js";

const PORT = Number(process.env.PORT || 4000);
const ALLOWLIST = (process.env.CORS_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Builds the modular-monolith Express app with helmet, CORS allowlist, rate limiting, and all modules.
export function createApp() {
  const app = express();
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || ALLOWLIST.includes(origin)) return cb(null, true);
        return cb(new Error("CORS origin blocked"));
      },
      credentials: true,
    })
  );
  app.use(rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: "8mb" }));
  app.use(attachUser);

  app.get("/health", (_req, res) => res.json({ status: "ok", app: "dharti-os", mode: "postgres-modular-monolith" }));
  app.use(authRouter);
  app.use(farmersRouter);
  app.use(intakeRouter);
  app.use(schedulerRouter);
  app.use(jobsRouter);
  app.use(toolsRouter);
  app.use(fleetRouter);
  app.use(billingRouter);
  app.use(dashboardRouter);
  app.use(passportRouter);
  app.use(auditRouter);
  app.use(chainRouter);

  app.use((err, _req, res, _next) => {
    console.error("API error:", err.message);
    res.status(500).json({ error: err.message || "Internal server error" });
  });
  return app;
}

