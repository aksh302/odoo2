"""One-shot seed script for Dharti Agri Rentals (Indore) demo data."""
import math
import random
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from eth_account import Account
from sqlalchemy import select

from app.models import (
    AdminSessionLocal,
    Booking,
    DEFAULT_OPERATOR_PRIVKEY,
    Farmer,
    Field,
    FinanceItem,
    Machine,
    Operator,
    Part,
    Tool,
    Village,
    init_db,
)
from app.trust import append_audit_entry

INDORE_VILLAGES = [
    "Sanwer", "Depalpur", "Mhow", "Hatod", "Betma", "Gautampura", "Rau", "Simrol",
    "Kampel", "Kshipra", "Mangliya", "Palda", "Tejaji Nagar", "Pithampur", "Bijasan",
    "Sukhliya", "Bicholi Hapsi", "Ralamandal", "Asrawad", "Limbodi", "Baroli", "Khandwa Road",
    "Choral", "Manpur", "Harsola", "Kishanpura", "Badgonda", "Gawli Palasia", "Bhatkhedi", "Ajnod",
    "Kudana", "Palia", "Alwasa", "Barda", "Chittoda", "Dakachya", "Datoda", "Devguradia",
    "Kanadia", "Khudel",
]

FARMER_NAMES = [
    "Ramesh Patidar", "Suresh Choudhary", "Mahesh Verma", "Dinesh Malviya", "Rajesh Jat",
    "Prakash Thakur", "Kailash Yadav", "Govind Sharma", "Narayan Patel", "Babulal Kumawat",
    "Harish Rathore", "Mukesh Gehlot", "Santosh Mandloi", "Shyam Pawar", "Devendra Solanki",
    "Anil Joshi", "Kamlesh Nagar", "Vinod Parmar", "Rakesh Dubey", "Mohan Chouhan",
]

OPERATOR_NAMES = [
    "Vikram Singh", "Arjun Malviya", "Deepak Verma", "Sunil Jat", "Rahul Patidar",
    "Manoj Yadav", "Pankaj Thakur", "Ajay Chouhan", "Rohit Parmar", "Nitin Rathore",
]

CROPS = ["soybean", "wheat", "gram", "cotton", "maize", "onion"]


def _make_geojson_square(lat: float, lng: float, acres: float) -> dict:
    """Build a simple GeoJSON square matching the field's acreage for map display and tests."""
    d = math.sqrt(acres * 4046.86) / 111320.0
    ring = [[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]
    return {"type": "Polygon", "coordinates": [ring]}


def seed() -> None:
    """Create schema if missing and insert a deterministic Indore fleet dataset once."""
    init_db()
    rng = random.Random(42)
    db = AdminSessionLocal()
    try:
        if db.scalar(select(Village).limit(1)) is not None:
            print("Database already seeded. Skipping.")
            return

        # 40 villages with per-district bigha->acre conversion factor inline
        villages = []
        for i, name in enumerate(INDORE_VILLAGES):
            angle = (2 * math.pi * i) / len(INDORE_VILLAGES)
            radius = 0.04 + (i % 5) * 0.035
            villages.append(
                Village(
                    name=name,
                    district="Indore",
                    bigha_to_acre=0.619,
                    lat=round(22.7196 + math.sin(angle) * radius, 5),
                    lng=round(75.8577 + math.cos(angle) * radius, 5),
                )
            )
        db.add_all(villages)
        db.flush()

        # 20 farmers (first 7 carry group agreed discount rates inline) + fields stored in acres
        farmers, fields = [], []
        for i, name in enumerate(FARMER_NAMES):
            v = villages[i % 15]
            if i < 4:
                g_name, g_rate, g_type = "Sanwer Soyabean Sangh", Decimal("900.00"), "tractor_rotavator"
            elif i < 7:
                g_name, g_rate, g_type = "Depalpur Kisan Samooh", Decimal("820.00"), "seed_drill"
            else:
                g_name, g_rate, g_type = None, None, None
            f = Farmer(
                village_id=v.id,
                name=name,
                phone=f"982600{1000 + i}",
                group_name=g_name,
                agreed_rate=g_rate,
                group_machine_type=g_type,
            )
            db.add(f)
            db.flush()
            farmers.append(f)

            bigha = round(rng.uniform(2.0, 10.0), 1)
            acres = round(bigha * v.bigha_to_acre, 2)
            fld = Field(
                farmer_id=f.id,
                village_id=v.id,
                name=f"{name.split()[0]} Plot 1",
                polygon=_make_geojson_square(v.lat + rng.uniform(-0.004, 0.004), v.lng + rng.uniform(-0.004, 0.004), acres),
                acres=acres,
                original_bigha=bigha,
                crop=CROPS[i % len(CROPS)],
            )
            db.add(fld)
            db.flush()
            fields.append(fld)

        # Fleet: 8 tractors, 5 seed drills, 2 combine harvesters, 2 straw reapers
        machines = []
        for i in range(8):
            machines.append(Machine(code=f"TR-{i+1:02d}", name=f"Tractor + Rotavator #{i+1}", type="tractor_rotavator", engine_hours=round(rng.uniform(110, 240), 1), service_due_hours=250.0, rate=Decimal("1000.00"), rate_unit="hour", current_village_id=villages[i % 10].id))
        for i in range(5):
            machines.append(Machine(code=f"SD-{i+1:02d}", name=f"Seed Drill #{i+1}", type="seed_drill", engine_hours=round(rng.uniform(60, 180), 1), service_due_hours=200.0, rate=Decimal("900.00"), rate_unit="acre", current_village_id=villages[(i + 2) % 10].id))
        for i in range(2):
            machines.append(Machine(code=f"CH-{i+1:02d}", name=f"Combine Harvester #{i+1}", type="combine_harvester", engine_hours=round(rng.uniform(200, 420), 1), service_due_hours=500.0, rate=Decimal("2000.00"), rate_unit="acre", current_village_id=villages[i].id))
        for i in range(2):
            machines.append(Machine(code=f"SR-{i+1:02d}", name=f"Straw Reaper #{i+1}", type="straw_reaper", engine_hours=round(rng.uniform(80, 160), 1), service_due_hours=300.0, rate=Decimal("1200.00"), rate_unit="acre", current_village_id=villages[i + 3].id))
        db.add_all(machines)
        db.flush()

        # 10 operators with simple unavailable_dates JSON
        demo_addr = Account.from_key(DEFAULT_OPERATOR_PRIVKEY).address
        for i, name in enumerate(OPERATOR_NAMES):
            skills = ["tractor_rotavator", "seed_drill"]
            if i < 4:
                skills.append("combine_harvester")
            if i < 5:
                skills.append("straw_reaper")
            db.add(Operator(name=name, phone=f"975500{2000 + i}", hourly_wage=Decimal("120.00") if i < 6 else Decimal("140.00"), pubkey_address=demo_addr, skills=skills, unavailable_dates=[], base_village_id=villages[i % 10].id))

        # 5 small tools (Rs 300/day, Rs 1000 deposit)
        for idx, name in enumerate(["Battery Sprayer 16L", "Power Weeder", "Manual Seed Planter", "Brush Cutter", "Earth Auger"], start=1):
            db.add(Tool(code=f"TL-{idx:02d}", name=name, daily_rate=Decimal("300.00"), deposit_amount=Decimal("1000.00"), late_fee_per_day=Decimal("150.00")))

        # Parts + finance items (EMI + subsidy)
        db.add_all([
            Part(sku="PT-001", name="Rotavator Blade L-Type", stock=24, reorder_level=10, unit_cost=Decimal("180.00")),
            Part(sku="PT-002", name="Oil Filter (Tractor)", stock=4, reorder_level=5, unit_cost=Decimal("320.00")),
            FinanceItem(kind="emi", machine_id=machines[0].id, label="HDFC Tractor EMI #7", amount=Decimal("14500.00"), due_date=date.today() + timedelta(days=10), paid=False),
            FinanceItem(kind="subsidy", machine_id=machines[8].id, label="SMAM Custom Hiring Subsidy", amount=Decimal("75000.00"), due_date=None, paid=False),
        ])

        # 20 pending bookings ready for fair-queue scheduling
        mtypes = ["tractor_rotavator", "tractor_rotavator", "tractor_rotavator", "tractor_rotavator", "seed_drill", "seed_drill", "combine_harvester", "straw_reaper"]
        base_created = datetime.now(timezone.utc) - timedelta(hours=20)
        today = date.today()
        for i in range(20):
            f, fld = farmers[i], fields[i]
            mtype = mtypes[i % len(mtypes)]
            req_date = today + timedelta(days=0 if i < 12 else 1)
            agreed = f.agreed_rate if f.agreed_rate is not None and f.group_machine_type == mtype else None
            db.add(
                Booking(
                    farmer_id=f.id,
                    field_id=fld.id,
                    machine_type=mtype,
                    requested_date=req_date,
                    estimated_hours=round(max(1.0, fld.acres * 0.75), 1),
                    status="pending",
                    priority=100,
                    group_name=f.group_name if agreed else None,
                    agreed_rate=agreed,
                    source="pwa" if i % 3 != 0 else "missed_call",
                    confirmation_text=f"नमस्ते {f.name}, आपकी {mtype} बुकिंग ({req_date}) दर्ज हो गई है। धरती एग्री रेंटल्स, इंदौर।",
                    created_at=base_created + timedelta(minutes=i * 25),
                )
            )

        db.flush()
        append_audit_entry(db, actor="seed", action="database_seeded", entity_type="system", entity_id="init", payload={"villages": 40, "machines": len(machines), "operators": 10, "farmers": 20, "bookings": 20, "tools": 5})
        db.commit()
        print(f"Seeded Dharti OS: 40 villages, {len(machines)} machines, 10 operators, 20 farmers, 20 bookings, 5 tools.")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    seed()
