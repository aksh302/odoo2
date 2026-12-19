import {
  addBooking,
  addFarmer,
  addFinanceItem,
  addInvoice,
  addJob,
  addMachine,
  addOperator,
  addPart,
  addTool,
  addVillage,
  nextId,
  resetStore,
} from "./store.js";
import { assignPendingBookings } from "./scheduler.js";
import { sealJob } from "./trust.js";

const VILLAGES = [
  "Sanwer", "Depalpur", "Mhow", "Hatod", "Betma", "Gautampura", "Rau", "Simrol",
  "Kampel", "Kshipra", "Mangliya", "Palda", "Tejaji Nagar", "Pithampur", "Bijasan",
  "Sukhliya", "Bicholi Hapsi", "Ralamandal", "Asrawad", "Limbodi", "Baroli", "Khandwa Road",
  "Choral", "Manpur", "Harsola", "Kishanpura", "Badgonda", "Gawli Palasia", "Bhatkhedi", "Ajnod",
  "Kudana", "Palia", "Alwasa", "Barda", "Chittoda", "Dakachya", "Datoda", "Devguradia",
  "Kanadia", "Khudel",
];
const FARMERS = [
  "Ramesh Patidar", "Suresh Choudhary", "Mahesh Verma", "Dinesh Malviya", "Rajesh Jat",
  "Prakash Thakur", "Kailash Yadav", "Govind Sharma", "Narayan Patel", "Babulal Kumawat",
  "Harish Rathore", "Mukesh Gehlot", "Santosh Mandloi", "Shyam Pawar", "Devendra Solanki",
  "Anil Joshi", "Kamlesh Nagar", "Vinod Parmar", "Rakesh Dubey", "Mohan Chouhan",
];
const OPERATORS = [
  "Vikram Singh", "Arjun Malviya", "Deepak Verma", "Sunil Jat", "Rahul Patidar",
  "Manoj Yadav", "Pankaj Thakur", "Ajay Chouhan", "Rohit Parmar", "Nitin Rathore",
];
const CROPS = ["soybean", "wheat", "gram", "cotton", "maize", "onion"];

// Reloads fresh demo data on every server start so the hackathon demo is always repeatable.
export function seed() {
  resetStore();
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  const villages = VILLAGES.map((name, i) => {
    const angle = (2 * Math.PI * i) / VILLAGES.length;
    const rad = 0.04 + (i % 5) * 0.03;
    return addVillage({ name, district: "Indore", lat: +(22.7196 + Math.sin(angle) * rad).toFixed(4), lng: +(75.8577 + Math.cos(angle) * rad).toFixed(4) });
  });

  const machines = [
    ...Array.from({ length: 8 }, (_, i) => addMachine({ code: `TR-${i + 1}`, name: `Tractor+Rotavator ${i + 1}`, type: "tractor_rotavator", rate: 1000, rate_unit: "hour", engine_hours: i === 0 ? 255 : 140 + i * 12, service_due_hours: 250, status: "available", village_id: villages[i].id })),
    ...Array.from({ length: 5 }, (_, i) => addMachine({ code: `SD-${i + 1}`, name: `Seed Drill ${i + 1}`, type: "seed_drill", rate: 900, rate_unit: "acre", engine_hours: 90 + i * 15, service_due_hours: 200, status: "available", village_id: villages[i + 2].id })),
    ...Array.from({ length: 2 }, (_, i) => addMachine({ code: `CH-${i + 1}`, name: `Combine Harvester ${i + 1}`, type: "combine_harvester", rate: 2000, rate_unit: "acre", engine_hours: 310 + i * 40, service_due_hours: 500, status: "available", village_id: villages[i].id })),
    ...Array.from({ length: 2 }, (_, i) => addMachine({ code: `SR-${i + 1}`, name: `Straw Reaper ${i + 1}`, type: "straw_reaper", rate: 1200, rate_unit: "acre", engine_hours: 110 + i * 20, service_due_hours: 300, status: "available", village_id: villages[i + 3].id })),
  ];

  const operators = OPERATORS.map((name, i) =>
    addOperator({
      name,
      phone: `97550020${String(i).padStart(2, "0")}`,
      skills: ["tractor_rotavator", "seed_drill", ...(i < 4 ? ["combine_harvester"] : []), ...(i < 5 ? ["straw_reaper"] : [])],
      village_id: villages[i].id,
      unavailable_dates: i === 9 ? [today] : [],
    })
  );

  const farmers = FARMERS.map((name, i) =>
    addFarmer({
      name,
      phone: `98260010${String(i).padStart(2, "0")}`,
      village_id: villages[i % 15].id,
      saved_acres: +(2 + (i % 6) * 0.8).toFixed(1),
      default_crop: CROPS[i % CROPS.length],
      group_name: i < 4 ? "Sanwer Sangh" : null,
    })
  );

  ["Battery Sprayer", "Power Weeder", "Seed Planter", "Brush Cutter", "Earth Auger"].forEach((name, i) =>
    addTool({ code: `TL-${i + 1}`, name, daily_rate: 300, deposit: 1000, status: "available" })
  );

  addPart({ name: "Rotavator Blade L-Type", stock: 24, reorder_level: 10 });
  addPart({ name: "Tractor Oil Filter", stock: 3, reorder_level: 5 });

  addFinanceItem({ kind: "emi", label: "HDFC Tractor Loan EMI #7", amount: 14500, due_date: tomorrow, status: "upcoming" });
  addFinanceItem({ kind: "emi", label: "SBI Harvester Loan EMI #4", amount: 28000, due_date: today, status: "upcoming" });
  addFinanceItem({ kind: "subsidy", label: "40% Combine Harvester Subsidy (SMAM)", amount: 720000, due_date: null, status: "claimed" });

  // 2 completed jobs with valid chained SHA-256 hashes + ECDSA signatures + invoices.
  const bDone1 = addBooking({ farmer_id: farmers[0].id, village_id: farmers[0].village_id, machine_type: "tractor_rotavator", acres: 3.0, crop: "soybean", needed_date: today, status: "completed", group_name: "Sanwer Sangh", rain_hold: false, source: "app", created_at: new Date(Date.now() - 86400000 * 2).toISOString() });
  const j1 = addJob(sealJob({ id: nextId("J"), booking_id: bDone1.id, assignment_id: null, machine_id: machines[0].id, operator_id: operators[0].id, status: "closed", start_meter: 250, end_meter: 252.5, acres_done: 3.0, diesel_litres: 11, photo_name: "field_01.jpg", farmer_confirmed: true, flagged: false, flag_reason: null }, null));
  addInvoice({ job_id: j1.id, loan_id: null, farmer_id: farmers[0].id, village_id: farmers[0].village_id, items: [{ label: "Tractor+Rotavator 2.5 hrs", amount: 2500 }], total: 2500, paid: true });

  const bDone2 = addBooking({ farmer_id: farmers[1].id, village_id: farmers[1].village_id, machine_type: "seed_drill", acres: 4.0, crop: "wheat", needed_date: today, status: "completed", group_name: "Sanwer Sangh", rain_hold: false, source: "app", created_at: new Date(Date.now() - 86400000 * 1.8).toISOString() });
  const j2 = addJob(sealJob({ id: nextId("J"), booking_id: bDone2.id, assignment_id: null, machine_id: machines[8].id, operator_id: operators[1].id, status: "closed", start_meter: 90, end_meter: 93.0, acres_done: 4.0, diesel_litres: 14, photo_name: "field_02.jpg", farmer_confirmed: true, flagged: false, flag_reason: null }, j1.record_hash));
  addInvoice({ job_id: j2.id, loan_id: null, farmer_id: farmers[1].id, village_id: farmers[1].village_id, items: [{ label: "Seed Drill 4.0 acres", amount: 3600 }], total: 3600, paid: false });

  // Remaining 18 bookings in mixed states (rain_hold, pending, draft) => 20 total bookings.
  const types = ["tractor_rotavator", "seed_drill", "combine_harvester", "straw_reaper"];
  for (let i = 2; i < 20; i++) {
    const f = farmers[i];
    const isRainHold = i >= 12 && i < 17;
    const isDraft = i >= 17;
    addBooking({
      farmer_id: f.id,
      village_id: f.village_id,
      machine_type: types[i % types.length],
      acres: f.saved_acres,
      crop: f.default_crop,
      needed_date: i % 2 === 0 ? today : tomorrow,
      status: isRainHold ? "rain_hold" : isDraft ? "draft" : "pending",
      group_name: f.group_name,
      rain_hold: isRainHold,
      source: isDraft ? "missed_call" : "app",
      created_at: new Date(Date.now() - (22 - i) * 3600000).toISOString(),
    });
  }

  assignPendingBookings();
}
