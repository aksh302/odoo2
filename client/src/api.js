const BASE = import.meta.env.VITE_API_URL || "http://localhost:4000";

// Wraps fetch with JSON handling and clear error messages for every tab component.
async function call(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Exposes all backend endpoints behind one small object.
export const api = {
  villages: () => call("/villages"),
  farmers: () => call("/farmers"),
  machines: () => call("/machines"),
  parts: () => call("/parts"),
  convert: (bigha, district) => call(`/convert?bigha=${bigha}&district=${encodeURIComponent(district)}`),
  createBooking: (body) => call("/bookings", { method: "POST", body: JSON.stringify(body) }),
  missedCall: (phone, machine_type) => call("/intake/missed-call", { method: "POST", body: JSON.stringify({ phone, machine_type }) }),
  queue: () => call("/queue"),
  assignQueue: () => call("/queue/assign", { method: "POST" }),
  rain100mm: () => call("/queue/rain", { method: "POST" }),
  jobs: () => call("/jobs"),
  startJob: (id, start_meter) => call(`/jobs/${id}/start`, { method: "POST", body: JSON.stringify({ start_meter }) }),
  closeJob: (id, body) => call(`/jobs/${id}/close`, { method: "POST", body: JSON.stringify(body) }),
  verifyChain: () => call("/trust/verify"),
  tamperJob: (id) => call(`/dev/tamper/${id}`, { method: "POST" }),
  tools: () => call("/tools"),
  checkoutTool: (id, farmer_id, days) => call(`/tools/${id}/checkout`, { method: "POST", body: JSON.stringify({ farmer_id, days }) }),
  checkinTool: (id, body) => call(`/tools/${id}/checkin`, { method: "POST", body: JSON.stringify(body) }),
  markBroken: (id) => call(`/machines/${id}/broken`, { method: "POST" }),
  ownerSummary: () => call("/owner/summary"),
  addPayment: (body) => call("/payments", { method: "POST", body: JSON.stringify(body) }),
};
