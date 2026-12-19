/*
 * Data shapes (all stored in memory; replace ONLY this file with PostgreSQL later):
 * farmer:       { id, name, phone, village_id, saved_acres, default_crop, group_name }
 * village:      { id, name, district, lat, lng }
 * machine:      { id, code, name, type, rate, rate_unit, engine_hours, service_due_hours, status, village_id }
 * operator:     { id, name, phone, skills[], village_id, unavailable_dates[] }
 * booking:      { id, farmer_id, village_id, machine_type, acres, crop, needed_date, status, group_name, rain_hold, source, created_at }
 * assignment:   { id, booking_id, machine_id, operator_id, start, end }
 * job:          { id, booking_id, assignment_id, machine_id, operator_id, status, start_meter, end_meter, acres_done, diesel_litres, photo_name, farmer_confirmed, flagged, flag_reason, record_hash, prev_hash, signature, created_at }
 * tool:         { id, code, name, daily_rate, deposit, status }
 * tool_loan:    { id, tool_id, farmer_id, out_at, due_at, returned_at, condition_out, condition_in, damage_charge, late_fee, deposit_refund }
 * part:         { id, name, stock, reorder_level }
 * invoice:      { id, job_id, loan_id, farmer_id, village_id, items[], total, paid, created_at }
 * payment:      { id, invoice_id, mode, amount, created_at }
 * finance_item: { id, kind, label, amount, due_date, status }
 */

const DISTRICT_FACTORS = new Map([["Indore", 0.62], ["Ujjain", 0.625], ["Dewas", 0.62], ["Dhar", 0.61]]);
const state = {
  seq: 1,
  farmers: [],
  villages: [],
  machines: [],
  operators: [],
  bookings: [],
  assignments: [],
  jobs: [],
  tools: [],
  tool_loans: [],
  parts: [],
  invoices: [],
  payments: [],
  finance_items: [],
};

// Generates unique string IDs without a database sequence.
export const nextId = (prefix) => `${prefix}-${state.seq++}`;
// Clears all in-memory tables so seed() and tests start from a clean slate.
export const resetStore = () => {
  state.seq = 1;
  Object.keys(state).forEach((k) => { if (Array.isArray(state[k])) state[k] = []; });
};
// Returns the district bigha-to-acre conversion factor (defaults to 0.62).
export const getDistrictFactor = (district) => DISTRICT_FACTORS.get(district) ?? 0.62;
// Returns a shallow copy of farmers so routes cannot mutate internal state directly.
export const getFarmers = () => state.farmers.map((x) => ({ ...x }));
// Finds a single farmer record by ID.
export const findFarmerById = (id) => state.farmers.find((x) => x.id === id) || null;
// Finds a farmer by phone number for missed-call intake.
export const findFarmerByPhone = (phone) => state.farmers.find((x) => x.phone === phone) || null;
// Inserts a new farmer record into memory.
export const addFarmer = (rec) => { const f = { id: rec.id || nextId("F"), ...rec }; state.farmers.push(f); return { ...f }; };
// Returns all villages with coordinates for travel estimates and dropdowns.
export const getVillages = () => state.villages.map((x) => ({ ...x }));
// Finds a village by ID for Haversine lookup and billing summaries.
export const findVillageById = (id) => state.villages.find((x) => x.id === id) || null;
// Inserts a village record during seeding.
export const addVillage = (rec) => { const v = { id: rec.id || nextId("V"), ...rec }; state.villages.push(v); return { ...v }; };
// Returns all fleet machines with engine hours and status.
export const getMachines = () => state.machines.map((x) => ({ ...x }));
// Finds one machine by ID.
export const findMachineById = (id) => state.machines.find((x) => x.id === id) || null;
// Inserts a machine into the fleet list.
export const addMachine = (rec) => { const m = { id: rec.id || nextId("M"), ...rec }; state.machines.push(m); return { ...m }; };
// Updates allowed fields on an existing machine (status, engine_hours, village_id).
export const updateMachine = (id, patch) => {
  const m = state.machines.find((x) => x.id === id);
  return m ? { ...Object.assign(m, patch) } : null;
};
// Returns all operators with skills and unavailable dates.
export const getOperators = () => state.operators.map((x) => ({ ...x, unavailable_dates: [...(x.unavailable_dates || [])] }));
// Inserts an operator record during seeding.
export const addOperator = (rec) => { const o = { id: rec.id || nextId("O"), ...rec }; state.operators.push(o); return { ...o }; };
// Returns all bookings.
export const getBookings = () => state.bookings.map((x) => ({ ...x }));
// Finds one booking by ID.
export const findBookingById = (id) => state.bookings.find((x) => x.id === id) || null;
// Creates a booking and stamps created_at if missing so queue ordering is stable.
export const addBooking = (rec) => {
  const b = { id: rec.id || nextId("B"), created_at: rec.created_at || new Date().toISOString(), rain_hold: false, ...rec };
  state.bookings.push(b);
  return { ...b };
};
// Patches an existing booking's status, hold flag, or date.
export const updateBooking = (id, patch) => {
  const b = state.bookings.find((x) => x.id === id);
  return b ? { ...Object.assign(b, patch) } : null;
};
// Returns all scheduled assignments.
export const getAssignments = () => state.assignments.map((x) => ({ ...x }));
// Stores a new non-overlapping assignment.
export const addAssignment = (rec) => { const a = { id: rec.id || nextId("A"), ...rec }; state.assignments.push(a); return { ...a }; };
// Removes upcoming assignments for a broken machine and returns the displaced booking IDs.
export const removeAssignmentsForMachine = (machineId) => {
  const removed = state.assignments.filter((a) => a.machine_id === machineId && new Date(a.end) >= new Date());
  state.assignments = state.assignments.filter((a) => !removed.includes(a));
  return removed.map((a) => a.booking_id);
};
// Returns all jobs in insertion order so hash-chain verification walks oldest-to-newest.
export const getJobs = () => state.jobs.map((x) => ({ ...x }));
// Finds one job by ID.
export const findJobById = (id) => state.jobs.find((x) => x.id === id) || null;
// Inserts a new job record.
export const addJob = (rec) => { const j = { id: rec.id || nextId("J"), created_at: rec.created_at || new Date().toISOString(), ...rec }; state.jobs.push(j); return { ...j }; };
// Updates a job record (used when starting, closing, or running the dev tamper demo).
export const updateJob = (id, patch) => {
  const j = state.jobs.find((x) => x.id === id);
  return j ? { ...Object.assign(j, patch) } : null;
};
// Returns all small tools.
export const getTools = () => state.tools.map((x) => ({ ...x }));
// Finds one tool by ID.
export const findToolById = (id) => state.tools.find((x) => x.id === id) || null;
// Inserts a tool record during seeding.
export const addTool = (rec) => { const t = { id: rec.id || nextId("T"), ...rec }; state.tools.push(t); return { ...t }; };
// Updates a tool's status when checked out or returned.
export const updateTool = (id, patch) => {
  const t = state.tools.find((x) => x.id === id);
  return t ? { ...Object.assign(t, patch) } : null;
};
// Returns all tool loans.
export const getToolLoans = () => state.tool_loans.map((x) => ({ ...x }));
// Finds the active unreturned loan for a tool.
export const findOpenLoanForTool = (toolId) => state.tool_loans.find((l) => l.tool_id === toolId && !l.returned_at) || null;
// Records a new tool checkout loan.
export const addToolLoan = (rec) => { const l = { id: rec.id || nextId("L"), ...rec }; state.tool_loans.push(l); return { ...l }; };
// Updates a tool loan on check-in with condition, late fee, and deposit refund.
export const updateToolLoan = (id, patch) => {
  const l = state.tool_loans.find((x) => x.id === id);
  return l ? { ...Object.assign(l, patch) } : null;
};
// Returns spare parts stock for the Fleet tab low-stock alert.
export const getParts = () => state.parts.map((x) => ({ ...x }));
// Inserts a spare part record during seeding.
export const addPart = (rec) => { const p = { id: rec.id || nextId("P"), ...rec }; state.parts.push(p); return { ...p }; };
// Returns all invoices.
export const getInvoices = () => state.invoices.map((x) => ({ ...x }));
// Inserts a new 0%-GST invoice.
export const addInvoice = (rec) => { const inv = { id: rec.id || nextId("I"), created_at: rec.created_at || new Date().toISOString(), ...rec }; state.invoices.push(inv); return { ...inv }; };
// Marks an invoice paid or partially paid after a payment entry.
export const updateInvoice = (id, patch) => {
  const inv = state.invoices.find((x) => x.id === id);
  return inv ? { ...Object.assign(inv, patch) } : null;
};
// Returns all recorded payments.
export const getPayments = () => state.payments.map((x) => ({ ...x }));
// Adds a cash, UPI, or deferred payment.
export const addPayment = (rec) => { const p = { id: rec.id || nextId("PAY"), created_at: new Date().toISOString(), ...rec }; state.payments.push(p); return { ...p }; };
// Returns EMI and subsidy finance items for the Owner tab.
export const getFinanceItems = () => state.finance_items.map((x) => ({ ...x }));
// Adds a finance item during seeding.
export const addFinanceItem = (rec) => { const fi = { id: rec.id || nextId("FI"), ...rec }; state.finance_items.push(fi); return { ...fi }; };
