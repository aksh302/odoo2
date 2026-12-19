# Dharti OS — Dispute-Proof Farm Machinery Rental & Credit Passport

> **"We turn every hour a tractor runs into proof a bank will trust."**
> Built for **Dharti Agri Rentals, Indore** (1,200 farmers · 40 villages · 8 tractors · 5 seed drills · 2 combine harvesters · 2 straw reapers · small tools · 10 operators).
> Machine hire has **NO GST (0%)**.

## Architecture (Modular Monolith — NO Docker, NO Redis)
```text
┌──────────────────────────────────────────────────────────────────────┐
│  React + Vite + Tailwind PWA (client/)                               │
│  Web Dashboard + Mobile Operator PWA (IndexedDB offline queue)       │
│  + Bank Verifier (/verify/passport) + EN/HI Toggle + Dark Mode       │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ REST + JWT (OTP 123456 dev)
┌──────────────────────────────▼───────────────────────────────────────┐
│  Node 20 Express Modular Monolith (server/src/modules/)              │
│  auth · farmers · intake · scheduler · jobs · tools · fleet          │
│  billing · dashboard · passport · audit · events · ml-client · chain │
│  + Postgres Outbox Worker (server/src/worker.js, no Redis)           │
└───┬──────────────────────────┬───────────────────────────┬───────────┘
    │ pg (dharti_app role)     │ HTTP (2s timeout+fallback)│ ethers v6
┌───▼────────────────────┐ ┌───▼────────────────────┐ ┌────▼──────────┐
│ PostgreSQL 16          │ │ Python FastAPI ML (ml/)│ │ Hardhat / Amoy│
│ btree_gist exclusion   │ │ IsolationForest anomaly│ │ JobAnchor.sol │
│ 30 tables + tenant_id  │ │ GBR rain demand        │ │ PassportReg.  │
│ audit_log INSERT-only  │ │ (photo CLIP stub TODO) │ │ Merkle roots  │
└────────────────────────┘ └────────────────────────┘ └───────────────┘
```

## 6-Scene → Feature Map
| Scene | Features |
|-------|----------|
| 1. Calls before monsoon | Booking form (bigha→acres via `district_conversion`), missed-call draft, voice note stub (Whisper TODO), group/sarpanch booking, Hindi confirmations in `notifications` |
| 2. After 100 mm rain | Fair queue (oldest + group rate), Open-Meteo rain + cached fallback, `Simulate 100 mm rain`, scheduler catching Postgres `23P01`, Recharts demand forecast, Gantt timeline |
| 3. Black soil | Operator PWA stepper (start meter → Leaflet polygon acres → photo SHA-256 → diesel → OTP `123456`), IndexedDB offline sync, ML anomaly check, `secp256k1` sign (AES-256-GCM encrypted key), SHA-256 hash chain, 0%-GST invoice |
| 4. Whitefly | Tool checkout/checkin with condition photos, ₹300/late day, damage deducted from ₹1,000 deposit, live board |
| 5. Wheat harvest | Engine-hour service alerts, parts reorder flags, `Mark broken` → event worker → re-solve + Hindi SMS, post-harvest straw-reaper offer (Kisan Samman Nidhi / MSP compliance) |
| 6. Owner & Credit Passport | Machine P&L (diesel + service + EMI), dues by village, operator pay, CSV export, EMI + 40% SMAM subsidy, **Farm Credit Passport** (Bronze/Silver/Gold + QR + bank consent verifier) |

## Exact Run Commands (Windows PowerShell)

### 1. Configure Environment
```powershell
Copy-Item server\.env.example server\.env
Copy-Item client\.env.example client\.env
# Edit server\.env and set PG_ADMIN_PASSWORD=<your local postgres password>
```

### 2. Install, Migrate & Seed (both `dharti` and `dharti_test`)
```powershell
cd server
npm.cmd install
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run db:migrate:test
npm.cmd run db:seed:test
cd ..

cd client
npm.cmd install
cd ..
```

### 3. Run All Tests
```powershell
# Node API + Postgres 23P01 + RBAC + hash chain tests (against dharti_test)
cd server
npm.cmd test
cd ..

# Solidity contracts (JobAnchor.sol + PassportRegistry.sol)
cd chain
npm.cmd test
cd ..

# Python FastAPI ML tests (requires Python 3.11 + venv in ml\.venv)
cd ml
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python train.py
pytest -v
cd ..
```

### 4. Start Everything (One Command)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev.ps1
```
Opens Hardhat node + deploys contracts, starts ML service (if `ml\.venv` exists), API + worker (`http://localhost:4000`), and React PWA (`http://localhost:5173`).

## Tamper Demo (Turn Audit Verification RED)
1. Open `http://localhost:5173/verify` and click **Verify Audit Chain** → **GREEN**.
2. In PowerShell, tamper a row as the `postgres` superuser (note: `dharti_app` is blocked with error `42501`):
```powershell
& "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -d dharti -c "UPDATE audit_log SET actor='TAMPERED_DEMO' WHERE id = (SELECT max(id) FROM audit_log);"
```
3. Click **Verify Audit Chain** again → flashes **RED** showing the exact tampered row ID.

## 4-Minute Hackathon Demo Script
1. **0:00 — Login & Dashboard**: Click **Owner** quick-role (OTP `123456`). Show KPI cards, income-vs-cost bar chart, live Indore rain card, and EN/HI + Dark mode toggles.
2. **0:45 — Calls Before Monsoon → Rain 100 mm**: Open **Bookings & Queue**, upload a dummy voice note (stub transcript → draft booking), check **Notifications** chat bubble in Hindi. Click **Simulate 100 mm Rain** → watch `rain_hold` release and Gantt **Scheduler** fill cleanly.
3. **1:30 — Operator PWA (Offline Ready)**: Open **Operator PWA**, start a job, tap a demo polygon on Leaflet, enter high diesel (`30 L`), OTP `123456`, close → ML anomaly flag appears immediately (`diesel ...x expected`).
4. **2:30 — Tamper Proof & RED Alert**: Open **Audit & Verify** → **GREEN**. Run the `psql` tamper `UPDATE` above → **RED**! Click **Batch Merkle Root** to show `merkletreejs` anchoring.
5. **3:20 — Farm Credit Passport**: Open **Credit Passport**, toggle **Share with bank (Farmer Consent)** ON, click **Issue Signed Credential**, then open **Bank View** (`/verify/passport`) → **VERIFIED GREEN**! Toggle consent OFF → **Access Blocked**.

## Prototype vs Production (Honest Breakdown)
- **Real & working**: PostgreSQL 16 schema + `btree_gist` `23P01` exclusion constraints, `dharti_app` INSERT-only `audit_log`, AES-256-GCM encrypted per-operator `secp256k1` keys, SHA-256 hash chain, OTP-bound HMAC, JWT/RBAC, Zod validation, Helmet/CORS/rate-limit, Postgres outbox event worker, `ethers` v6 + `merkletreejs` + Hardhat contracts, IndexedDB offline job-close queue, EN/HI i18n, light/dark design system.
- **Mocked / Stubbed**: WhatsApp/SMS/IVR delivery (stored in `notifications` table), Whisper voice transcription (`POST /intake/voice` stub), CLIP photo verification (`POST /predict/photo` stub), dev OTP (`123456`), satellite imagery.
- **Synthetic**: ML training data in `ml/train.py` (seeded Indore ratios with injected diesel/meter fraud cases).
- **Moved to `legacy/`**: Earlier FastAPI (`legacy/api/`), initial PWA (`legacy/pwa/`), Docker compose (`legacy/deploy/`).
