import {
  addAssignment,
  addJob,
  findFarmerById,
  findMachineById,
  findVillageById,
  getAssignments,
  getBookings,
  getMachines,
  getOperators,
  removeAssignmentsForMachine,
  updateBooking,
  updateMachine,
} from "./store.js";

const BASE_RATES = { tractor_rotavator: 1000, seed_drill: 900, combine_harvester: 2000, straw_reaper: 1200 };
const GROUP_DISCOUNT = 0.9; // 10% group discount when farmers book together.

// Estimates tractor travel minutes between two villages using Haversine GPS distance.
export function haversineMinutes(v1, v2) {
  if (!v1 || !v2 || v1.id === v2.id) return 0;
  const r = (d) => (d * Math.PI) / 180;
  const dLat = r(v2.lat - v1.lat);
  const dLng = r(v2.lng - v1.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(v1.lat)) * Math.cos(r(v2.lat)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(a));
  return Math.max(10, Math.round((km / 22) * 60));
}

// Refuses any assignment whose time window overlaps an existing booking for the same machine or operator.
export function hasOverlap(existingAssignments, { machine_id, operator_id, start, end }) {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  return existingAssignments.some((a) => {
    const sameResource = a.machine_id === machine_id || a.operator_id === operator_id;
    return sameResource && s < new Date(a.end).getTime() && new Date(a.start).getTime() < e;
  });
}

// Computes the effective hourly/acre rate, honouring a 10% group booking discount.
export function getEffectiveRate(booking) {
  const base = BASE_RATES[booking.machine_type] ?? 1000;
  return booking.group_name ? Math.round(base * GROUP_DISCOUNT) : base;
}

// Builds the fair queue ordered strictly oldest-first so nobody can jump ahead.
export function getFairQueue() {
  return getBookings()
    .filter((b) => ["draft", "pending", "assigned", "rain_hold"].includes(b.status))
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
    .map((b, idx) => {
      const f = findFarmerById(b.farmer_id);
      const v = findVillageById(b.village_id);
      const a = getAssignments().find((x) => x.booking_id === b.id);
      return {
        position: idx + 1,
        ...b,
        farmer_name: f?.name || "Unknown",
        village_name: v?.name || "Unknown",
        effective_rate: getEffectiveRate(b),
        assignment: a || null,
      };
    });
}

// Greedily assigns pending bookings oldest-first while respecting travel time, leave dates, and overlaps.
export function assignPendingBookings() {
  const pending = getBookings()
    .filter((b) => b.status === "pending" && !b.rain_hold)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const assigned = [];
  const unassigned = [];

  for (const bk of pending) {
    const targetVillage = findVillageById(bk.village_id);
    const machines = getMachines()
      .filter((m) => m.type === bk.machine_type && m.status !== "broken")
      .sort((a, b) => haversineMinutes(findVillageById(a.village_id), targetVillage) - haversineMinutes(findVillageById(b.village_id), targetVillage));
    const ops = getOperators().filter((o) => o.skills.includes(bk.machine_type) && !o.unavailable_dates.includes(bk.needed_date));
    const durationHrs = Math.max(1, Math.round((bk.acres || 2) * 0.75));
    let placed = false;

    for (let hour = 7; hour <= 17 && !placed; hour++) {
      const start = new Date(`${bk.needed_date}T${String(hour).padStart(2, "0")}:00:00Z`);
      for (const m of machines) {
        const travelMins = haversineMinutes(findVillageById(m.village_id), targetVillage);
        const end = new Date(start.getTime() + (durationHrs * 60 + travelMins) * 60000);
        for (const op of ops) {
          if (hasOverlap(getAssignments(), { machine_id: m.id, operator_id: op.id, start, end })) continue;
          const asn = addAssignment({ booking_id: bk.id, machine_id: m.id, operator_id: op.id, start: start.toISOString(), end: end.toISOString(), travel_minutes: travelMins });
          updateBooking(bk.id, { status: "assigned" });
          addJob({ booking_id: bk.id, assignment_id: asn.id, machine_id: m.id, operator_id: op.id, status: "pending", start_meter: m.engine_hours, end_meter: null, acres_done: null, diesel_litres: null, photo_name: null, farmer_confirmed: false, flagged: false, flag_reason: null, record_hash: null, prev_hash: null, signature: null });
          assigned.push({ booking_id: bk.id, machine_code: m.code, operator_name: op.name, travel_minutes: travelMins, start: asn.start, end: asn.end });
          placed = true;
          break;
        }
        if (placed) break;
      }
    }
    if (!placed) unassigned.push(bk.id);
  }
  return { assigned, unassigned };
}

// Releases rain holds after 100mm rain and re-runs fair-queue assignment across all pending bookings.
export function releaseRainAndReassign() {
  const held = getBookings().filter((b) => b.rain_hold || b.status === "rain_hold");
  held.forEach((b) => updateBooking(b.id, { rain_hold: false, status: "pending" }));
  const result = assignPendingBookings();
  return { released: held.length, ...result };
}

// Marks a machine broken, frees its upcoming bookings, re-runs assignment, and builds a Hindi notice.
export function markMachineBroken(machineId) {
  const machine = findMachineById(machineId);
  if (!machine) return null;
  updateMachine(machineId, { status: "broken" });
  const displacedIds = removeAssignmentsForMachine(machineId);
  const farmers = [];
  for (const bid of displacedIds) {
    const bk = updateBooking(bid, { status: "pending" });
    if (bk) {
      const f = findFarmerById(bk.farmer_id);
      if (f) farmers.push(f.name);
    }
  }
  const result = assignPendingBookings();
  const names = farmers.length ? farmers.join(", ") : "कोई प्रतीक्षारत किसान नहीं";
  const message_hi = `मशीन ${machine.code} खराब हो गई है। प्रभावित किसान (${names}) को सूचना भेजी गई और कतार दोबारा तय की गई।`;
  return { machine_code: machine.code, displaced: displacedIds, notified_farmers: farmers, message_hi, ...result };
}
