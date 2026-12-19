const BASE = import.meta.env.VITE_API_URL || "http://localhost:4000";

// Reads the saved JWT access token from localStorage.
export const getToken = () => localStorage.getItem("dharti_token") || "";
// Reads the current user object from localStorage.
export const getUser = () => {
  try { return JSON.parse(localStorage.getItem("dharti_user") || "null"); } catch { return null; }
};
// Saves session tokens and user metadata after OTP login.
export const saveSession = (data) => {
  localStorage.setItem("dharti_token", data.access_token);
  localStorage.setItem("dharti_refresh", data.refresh_token);
  localStorage.setItem("dharti_user", JSON.stringify(data.user));
};
// Clears session tokens on logout.
export const clearSession = () => {
  localStorage.removeItem("dharti_token");
  localStorage.removeItem("dharti_refresh");
  localStorage.removeItem("dharti_user");
};

// Wraps fetch with Bearer token injection and clean error extraction.
export async function apiFetch(path, opts = {}) {
  const token = getToken();
  const isForm = opts.body instanceof FormData;
  const headers = { ...(isForm ? {} : { "Content-Type": "application/json" }), ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { ...opts, headers });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(data?.error ? (typeof data.error === "string" ? data.error : "Validation error") : `HTTP ${res.status}`);
  return data;
}

// Exposes typed-feel helper methods for every Dharti OS backend endpoint.
export const api = {
  baseUrl: BASE,
  requestOtp: (phone) => apiFetch("/auth/request-otp", { method: "POST", body: JSON.stringify({ phone }) }),
  verifyOtp: (phone, otp, role) => apiFetch("/auth/verify-otp", { method: "POST", body: JSON.stringify({ phone, otp, role }) }),
  dashboard: () => apiFetch("/dashboard/summary"),
  readonlyShare: () => apiFetch("/dashboard/readonly-share"),
  weatherRain: () => apiFetch("/weather/rain"),
  villages: () => apiFetch("/villages"),
  farmers: () => apiFetch("/farmers"),
  convertBigha: (bigha, district) => apiFetch(`/convert/bigha?bigha=${bigha}&district=${encodeURIComponent(district)}`),
  setConsent: (id, consent) => apiFetch(`/farmers/${id}/consent`, { method: "PATCH", body: JSON.stringify({ consent }) }),
  bookings: () => apiFetch("/bookings"),
  createBooking: (body) => apiFetch("/bookings", { method: "POST", body: JSON.stringify(body) }),
  missedCall: (phone, machine_type) => apiFetch("/intake/missed-call", { method: "POST", body: JSON.stringify({ phone, machine_type }) }),
  voiceBooking: (formData) => apiFetch("/intake/voice", { method: "POST", body: formData }),
  queue: () => apiFetch("/queue"),
  assignQueue: () => apiFetch("/queue/assign", { method: "POST" }),
  rainEvent: (rainfall_mm = 100) => apiFetch("/rain-event", { method: "POST", body: JSON.stringify({ rainfall_mm, week: 28, crop: "soybean" }) }),
  timeline: () => apiFetch("/scheduler/timeline"),
  jobs: () => apiFetch("/jobs"),
  startJob: (id, start_meter) => apiFetch(`/jobs/${id}/start`, { method: "POST", body: JSON.stringify({ start_meter }) }),
  closeJob: (id, body) => apiFetch(`/jobs/${id}/close`, { method: "POST", body: JSON.stringify(body) }),
  verifyJob: (id) => apiFetch(`/verify/job/${id}`),
  verifyAudit: () => apiFetch("/verify/audit"),
  auditLog: () => apiFetch("/audit"),
  anchors: () => apiFetch("/anchors"),
  anchorMerkle: () => apiFetch("/anchors/merkle", { method: "POST" }),
  tamperJob: (id) => apiFetch(`/dev/tamper/${id}`, { method: "POST" }),
  toolsBoard: () => apiFetch("/tools/board"),
  checkoutTool: (id, formData) => apiFetch(`/tools/${id}/checkout`, { method: "POST", body: formData }),
  checkinTool: (id, formData) => apiFetch(`/tools/${id}/checkin`, { method: "POST", body: formData }),
  machines: () => apiFetch("/machines"),
  parts: () => apiFetch("/parts"),
  setMachineStatus: (id, status) => apiFetch(`/machines/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
  serviceMachine: (id, description, cost) => apiFetch(`/machines/${id}/service`, { method: "POST", body: JSON.stringify({ description, cost }) }),
  updatePartStock: (id, stock) => apiFetch(`/parts/${id}`, { method: "PATCH", body: JSON.stringify({ stock }) }),
  invoices: () => apiFetch("/invoices"),
  addPayment: (body) => apiFetch("/payments", { method: "POST", body: JSON.stringify(body) }),
  finance: () => apiFetch("/billing/finance"),
  duesByVillage: () => apiFetch("/billing/dues-by-village"),
  operatorPay: () => apiFetch("/billing/operator-pay"),
  notifications: () => apiFetch("/notifications"),
  passport: (farmerId) => apiFetch(`/passport/${farmerId}`),
  issuePassport: (farmerId) => apiFetch(`/passport/${farmerId}/issue`, { method: "POST" }),
  verifyPassport: (farmerId) => apiFetch(`/verify/passport/${farmerId}`),
};
