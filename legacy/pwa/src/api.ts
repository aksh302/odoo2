export const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${text}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getJobs: () => req<any[]>("/jobs"),
  startJob: (id: string, start_meter: number) =>
    req<any>(`/jobs/${id}/start`, { method: "POST", body: JSON.stringify({ start_meter }) }),
  closeJob: (id: string, body: any) =>
    req<any>(`/jobs/${id}/close`, { method: "POST", body: JSON.stringify(body) }),
  getQueue: () => req<{ queue: any[] }>("/queue"),
  runSchedule: () => req<any>("/schedule/run", { method: "POST" }),
  rainEvent: (rainfall_mm: number, shift_days = 1) =>
    req<any>("/rain-event", { method: "POST", body: JSON.stringify({ rainfall_mm, shift_days, week: 28, crop: "soybean" }) }),
  missedCall: (phone: string, machine_type: string) =>
    req<any>("/intake/missed-call", { method: "POST", body: JSON.stringify({ phone, machine_type }) }),
  getMachines: () => req<any[]>("/machines"),
  getOperators: () => req<any[]>("/operators"),
  getFarmers: () => req<any[]>("/farmers"),
  setMachineStatus: (id: string, status: string) =>
    req<any>(`/machines/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
  getToolsBoard: () => req<{ tools: any[] }>("/tools/board"),
  checkoutTool: (id: string, farmer_id: string, days: number) =>
    req<any>(`/tools/${id}/checkout`, { method: "POST", body: JSON.stringify({ farmer_id, days }) }),
  checkinTool: (id: string, condition_in: string, damage_deduction: number) =>
    req<any>(`/tools/${id}/checkin`, { method: "POST", body: JSON.stringify({ condition_in, damage_deduction }) }),
  getDashboard: () => req<any>("/dashboard/summary"),
  getOperatorPay: () => req<{ operators: any[] }>("/billing/operator-pay"),
  verifyAudit: () => req<any>("/verify/audit"),
  verifyJob: (id: string) => req<any>(`/verify/job/${id}`),
};
