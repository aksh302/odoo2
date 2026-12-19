# Dharti Simple — Minimal Farm Machinery Rental App

A small, readable hackathon MVP for **Dharti Agri Rentals, Indore**:
- **Backend (`server/`)**: Node.js 20+ + Express (plain JS), **no database** (in-memory store in `server/store.js`), Node built-in `crypto` (SHA-256 + ECDSA).
- **Frontend (`client/`)**: React + Vite (plain JS), single page with 6 tabs, minimal CSS, role dropdown (`Staff`, `Operator`, `Owner`).
- **Pricing**: Tractor+Rotavator Rs1000/hr, Seed Drill Rs900/ac, Combine Harvester Rs2000/ac, Straw Reaper Rs1200/ac, Small Tools Rs300/day + Rs1000 deposit. **NO GST** on machine hire.

## Files
- `server/index.js` — Express server entry (`npm run dev`, port `4000`).
- `server/store.js` — **Only** file holding arrays/Maps + documented data shapes.
- `server/seed.js` — Reloads demo data on boot (40 villages, 17 machines, 10 operators, 5 tools, 20 farmers, 20 bookings, 2 signed jobs, 2 EMIs, 1 40% subsidy, 2 parts with 1 low stock).
- `server/scheduler.js` — Fair queue (oldest first, 10% group discount), Haversine travel time, `hasOverlap()` double-booking check, `100 mm rain`, `Mark broken` re-solve.
- `server/trust.js` — Canonical JSON, SHA-256 hash chain, ECDSA signing (Node `crypto`), `verifyChain()`.
- `server/routes.js` — All REST routes (calls only `store.js`, `scheduler.js`, `trust.js`).
- `server/test/dharti.test.js` — 4 `node:test` checks.
- `client/src/App.jsx` + `client/src/api.js` + `client/src/components/` (`IntakeTab`, `QueueTab`, `JobsTab`, `ToolsTab`, `FleetTab`, `OwnerTab`).

## Exact Run Commands (Windows PowerShell)

### 1. Install dependencies & run the 4 tests
```powershell
cd server
npm.cmd install
npm.cmd test

cd ..\client
npm.cmd install
```

### 2. Start Backend (Terminal 1)
```powershell
cd server
npm.cmd run dev
```
Runs at `http://localhost:4000` (health check: `http://localhost:4000/health`).

### 3. Start Frontend (Terminal 2)
```powershell
cd client
npm.cmd run dev
```
Open `http://localhost:5173`. (API URL comes from `client\.env`: `VITE_API_URL=http://localhost:4000`.)

### 4. Production build check (optional)
```powershell
cd client
npm.cmd run build
```

## 6-Step Live Demo Script (All Scenes)
1. **INTAKE (Calls before monsoon)**: Pick a returning farmer (saved acres autofill), switch **Bigha → Acres** (uses district factor `0.62`), click **Create Booking** to show the Hindi confirmation. Then click **Simulate missed call** to create a draft booking, or check **Group booking** to add multiple farmers together.
2. **QUEUE (After 100 mm rain)**: Show the fair queue ordered oldest-first (with `*` 10% group discount). Click **Assign** (greedy travel-time + no double-booking), then click **100 mm rain** to release `rain_hold` bookings and re-assign.
3. **JOBS (Black soil + Trust chain)**: Click **Start**, then **Close** a job with high diesel (e.g. `30 L` on `2 acres`), select a photo file, tick **Farmer confirmed**, enter OTP `123456`, click **Close & Sign Job** → shows **anomaly flag** (`diesel ...x expected`) and 0%-GST bill. Click **Verify chain** (**GREEN**). Click **Tamper (dev)** on a closed job, then click **Verify chain** again → turns **RED** showing the exact tampered job ID!
4. **TOOLS (Whitefly)**: Checkout a sprayer to a farmer (`Rs1000` deposit held). Check it back in as **damaged** with a damage charge (e.g. `200`) to see the automatic `Rs300`/late-day math and remaining deposit refund (`Rs800`).
5. **FLEET (Wheat harvest)**: Point out `TR-1` flagged **Service due** and `Tractor Oil Filter` flagged **Low stock**. Click **Mark broken** on an assigned machine → un-assigns upcoming jobs, re-runs the queue, and displays the **Hindi notice** listing waiting farmers notified. Closing any combine harvester job also auto-creates a pending `straw_reaper` booking!
6. **OWNER (After harvest)**: Show income per machine, idle machines, dues by village, operator pay (`hours × Rs150`), EMI + **40% harvester subsidy**, per-farmer bills (**no GST**), and record a `cash`/`upi`/`deferred` payment.

## How to Swap `server/store.js` for PostgreSQL Later
Routes in `server/routes.js`, `server/scheduler.js`, and `server/trust.js` **never** touch any arrays directly — they only call functions exported by `server/store.js`. To move to PostgreSQL:
1. Keep the exact same exported function names and return shapes in `server/store.js` (e.g., `getBookings()`, `addBooking()`, `updateMachine()`, `addJob()`, `updateInvoice()`).
2. Make those functions `async` and replace the array reads/pushes with SQL queries (`pg` pool or Prisma/Drizzle).
3. Add `await` in `routes.js` and `scheduler.js` where store functions are called.
4. Keep the same `data shapes` documented at the top of `store.js` as your table columns — and add a PostgreSQL `EXCLUDE USING gist` constraint on `assignments (machine_id, tstzrange)` and `(operator_id, tstzrange)` to enforce `hasOverlap()` atomically inside the DB.
