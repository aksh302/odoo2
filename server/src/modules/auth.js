import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { DEFAULT_TENANT_ID, query } from "../db.js";

const JWT_SECRET = process.env.JWT_SECRET || "dev-change-this-jwt-secret-min-32-chars";
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "dev-change-this-refresh-secret-32-chars";
const MOCK_OTP = process.env.DEV_MOCK_OTP || "123456";

// Masks phone numbers for non-owner roles so PII is not over-exposed.
export function maskPhone(phone, role) {
  if (!phone) return null;
  if (role === "owner" || role === "staff") return phone;
  return `${phone.slice(0, 2)}******${phone.slice(-2)}`;
}

// Issues a short-lived access JWT plus a refresh JWT bound to the user's role.
function issueTokens(user) {
  const payload = { sub: user.id, role: user.role, name: user.name, phone: user.phone, tenant_id: user.tenant_id };
  const access_token = jwt.sign(payload, JWT_SECRET, { expiresIn: "2h" });
  const refresh_token = jwt.sign({ sub: user.id }, REFRESH_SECRET, { expiresIn: "7d" });
  return { access_token, refresh_token };
}

// Parses optional Bearer token onto req.user so public endpoints can still inspect roles.
export function attachUser(req, _res, next) {
  const hdr = req.headers.authorization || "";
  if (hdr.startsWith("Bearer ")) {
    try {
      req.user = jwt.verify(hdr.slice(7), JWT_SECRET);
    } catch {
      req.user = null;
    }
  }
  next();
}

// Blocks unauthenticated access on protected endpoints.
export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Authentication required" });
  next();
}

// Enforces role-based access control on sensitive routes.
export function requireRole(...allowed) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({ error: `Forbidden: requires role ${allowed.join(" or ")}` });
    }
    next();
  };
}

export const authRouter = Router();

const requestOtpSchema = z.object({ phone: z.string().min(8).max(20) });
const verifyOtpSchema = z.object({
  phone: z.string().min(8).max(20),
  otp: z.string().length(6),
  role: z.enum(["owner", "staff", "operator", "farmer", "mechanic", "bank"]).optional(),
});

// Simulates sending a 6-digit OTP (always 123456 in dev).
authRouter.post("/auth/request-otp", (req, res) => {
  const parsed = requestOtpSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  res.json({ ok: true, phone: parsed.data.phone, dev_hint: "Use mock OTP 123456" });
});

// Verifies the dev OTP and returns short-lived JWT + refresh token + user profile.
authRouter.post("/auth/verify-otp", async (req, res) => {
  const parsed = verifyOtpSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
  if (parsed.data.otp !== MOCK_OTP) return res.status(401).json({ error: "Invalid OTP (use 123456 in dev)" });

  let { rows } = await query("SELECT * FROM users WHERE phone = $1", [parsed.data.phone]);
  let user = rows[0];
  if (!user) {
    const role = parsed.data.role || "farmer";
    const inserted = await query(
      `INSERT INTO users(tenant_id, phone, name, role) VALUES ($1,$2,$3,$4) RETURNING *`,
      [DEFAULT_TENANT_ID, parsed.data.phone, `${role.toUpperCase()} ${parsed.data.phone.slice(-4)}`, role]
    );
    user = inserted.rows[0];
  }
  const tokens = issueTokens(user);
  res.json({ ...tokens, user: { id: user.id, name: user.name, phone: user.phone, role: user.role } });
});

// Exchanges a valid refresh token for a new access JWT without re-entering OTP.
authRouter.post("/auth/refresh", async (req, res) => {
  const token = req.body?.refresh_token;
  if (!token) return res.status(400).json({ error: "refresh_token required" });
  try {
    const decoded = jwt.verify(token, REFRESH_SECRET);
    const { rows } = await query("SELECT * FROM users WHERE id = $1", [decoded.sub]);
    if (!rows[0]) return res.status(401).json({ error: "User not found" });
    res.json(issueTokens(rows[0]));
  } catch {
    res.status(401).json({ error: "Invalid refresh token" });
  }
});

// Returns the currently logged-in user's profile and role.
authRouter.get("/auth/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});
