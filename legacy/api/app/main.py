"""Single-file FastAPI entrypoint holding all Dharti OS routes and request schemas."""
import base64
import math
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field as PField
from shapely.geometry import Polygon, shape
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.ml import check_job_anomaly, forecast_rain_demand
from app.models import (
    Booking,
    CORS_ORIGINS,
    Farmer,
    Field,
    Invoice,
    Job,
    MOCK_FARMER_OTP,
    Machine,
    Operator,
    Payment,
    Tool,
    ToolLoan,
    UPLOAD_DIR,
    Village,
    get_db,
    init_db,
)
from app.scheduler import (
    get_fair_queue,
    handle_machine_breakdown,
    handle_rain_event,
    mock_notify,
    schedule_pending_bookings,
)
from app.trust import (
    anchor_record_hash,
    append_audit_entry,
    build_job_canonical_payload,
    compute_record_hash,
    sha256_hex,
    sign_hash_secp256k1,
    verify_audit_chain,
    verify_record_hash_on_chain,
)

SQM_PER_ACRE = 4046.8564224
MACHINE_HI = {
    "tractor_rotavator": "ट्रैक्टर + रोटावेटर",
    "seed_drill": "सीड ड्रिल",
    "combine_harvester": "कंबाइन हार्वेस्टर",
    "straw_reaper": "स्ट्रॉ रीपर",
}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Ensure tables and audit_log INSERT-only grants exist as soon as the server boots."""
    init_db()
    yield


app = FastAPI(title="Dharti OS API", version="0.2.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


# --- Request schemas ---
class BookingCreate(BaseModel):
    farmer_id: UUID
    field_id: UUID | None = None
    machine_type: str
    requested_date: date
    estimated_hours: float = 2.0
    priority: int = 100
    notes: str | None = None


class MissedCallIntake(BaseModel):
    phone: str
    machine_type: str = "tractor_rotavator"
    requested_date: date | None = None


class RainEventRequest(BaseModel):
    rainfall_mm: float = 25.0
    shift_days: int = 1
    week: int = 28
    crop: str = "soybean"


class MachineStatusUpdate(BaseModel):
    status: str = PField(..., pattern="^(available|busy|maintenance|broken)$")


class JobStartRequest(BaseModel):
    start_meter: float


class JobCloseRequest(BaseModel):
    end_meter: float
    polygon: dict[str, Any] | None = None
    area_acres: float | None = None
    diesel_litres: float = 8.0
    farmer_otp: str = "123456"
    photo_base64: str | None = None


class ToolCheckoutRequest(BaseModel):
    farmer_id: UUID
    days: int = 1
    condition_out: str = "good"


class ToolCheckinRequest(BaseModel):
    condition_in: str = "good"
    damage_deduction: Decimal = Decimal("0.00")
    returned_at: datetime | None = None


class PaymentCreate(BaseModel):
    invoice_id: UUID
    amount: Decimal
    mode: str = PField(..., pattern="^(cash|upi|deferred)$")
    reference: str | None = None


class BighaConvertRequest(BaseModel):
    district: str = "Indore"
    bigha: float


# --- Pure domain helpers ---
def hindi_confirmation(farmer_name: str, machine_type: str, req_date: date, rate_text: str = "") -> str:
    """Build a short Hindi confirmation message so farmers get booking details in their own language."""
    label = MACHINE_HI.get(machine_type, machine_type)
    rate_part = f" दर: {rate_text}।" if rate_text else ""
    return f"नमस्ते {farmer_name}, आपकी {label} की बुकिंग {req_date.isoformat()} के लिए दर्ज हो गई है।{rate_part} जीएसटी लागू नहीं है। धरती एग्री रेंटल्स।"


def polygon_acres(geojson: dict[str, Any] | None) -> float:
    """Compute field area in acres from a GeoJSON polygon using shapely without needing PostGIS."""
    if not geojson:
        return 0.0
    geom = shape(geojson)
    if not isinstance(geom, Polygon) or geom.is_empty:
        raise ValueError("polygon must be a valid GeoJSON Polygon")
    coords = list(geom.exterior.coords)
    mean_lat = sum(c[1] for c in coords) / len(coords)
    m_lat = 111132.92 - 559.82 * math.cos(2 * math.radians(mean_lat))
    m_lng = 111412.84 * math.cos(math.radians(mean_lat))
    pts = [(c[0] * m_lng, c[1] * m_lat) for c in coords]
    area_sqm = abs(sum(pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1] for i in range(len(pts) - 1))) / 2.0
    return round(area_sqm / SQM_PER_ACRE, 3)


def compute_tool_settlement(
    *,
    daily_rate: Decimal,
    deposit_held: Decimal,
    late_fee_per_day: Decimal,
    checked_out_at: datetime,
    due_at: datetime,
    returned_at: datetime,
    damage_deduction: Decimal,
) -> dict[str, Decimal | int]:
    """Calculate rent, late fee, damage deduction, and remaining deposit refund (never negative)."""
    rent_days = max(1, math.ceil((due_at - checked_out_at).total_seconds() / 86400.0))
    rent_amount = (Decimal(rent_days) * daily_rate).quantize(Decimal("0.01"))
    late_secs = (returned_at - due_at).total_seconds()
    late_days = math.ceil(late_secs / 86400.0) if late_secs > 0 else 0
    late_fee = (Decimal(late_days) * late_fee_per_day).quantize(Decimal("0.01"))
    damage = max(Decimal("0.00"), Decimal(str(damage_deduction))).quantize(Decimal("0.01"))
    refund = (deposit_held - min(deposit_held, late_fee + damage)).quantize(Decimal("0.01"))
    return {"rent_days": rent_days, "late_days": late_days, "rent_amount": rent_amount, "late_fee": late_fee, "damage_deduction": damage, "deposit_refund": refund}


def create_invoice_for_job(db: Session, job: Job, *, actor: str = "billing") -> Invoice:
    """Create a 0%-GST itemised invoice from a closed job so billing always matches verified meters/acres."""
    existing = db.scalar(select(Invoice).where(Invoice.job_id == job.id))
    if existing:
        return existing
    machine = db.get(Machine, job.machine_id)
    booking = job.booking
    farmer = db.get(Farmer, booking.farmer_id)
    rate = booking.agreed_rate if booking.agreed_rate is not None else (machine.rate if machine else Decimal("1000.00"))
    unit = machine.rate_unit if machine else "hour"
    qty = Decimal(str(round(max(0.5, (job.end_meter or 0) - (job.start_meter or 0)), 2))) if unit == "hour" else Decimal(str(round(max(0.25, job.area_acres or 1.0), 2)))
    subtotal = (qty * Decimal(str(rate))).quantize(Decimal("0.01"))
    inv_no = f"DH-{datetime.now(timezone.utc).year}-{(db.scalar(select(func.count(Invoice.id))) or 0) + 1:04d}"
    items = [{"description": f"{machine.name if machine else booking.machine_type} hire (No GST)", "qty": float(qty), "unit": unit, "unit_price": float(rate), "amount": float(subtotal)}]
    inv = Invoice(invoice_no=inv_no, booking_id=booking.id, job_id=job.id, farmer_id=farmer.id, village_id=farmer.village_id, items=items, subtotal=subtotal, gst_rate=Decimal("0.00"), gst_amount=Decimal("0.00"), total=subtotal, status="unpaid")
    db.add(inv)
    db.flush()
    append_audit_entry(db, actor=actor, action="invoice_created", entity_type="invoice", entity_id=str(inv.id), payload={"invoice_no": inv_no, "total": float(subtotal), "gst": 0.0})
    return inv


def compute_dues_by_village(db: Session) -> list[dict[str, Any]]:
    """Roll up billed, paid, and overdue balances per village for collection follow-up."""
    villages = {v.id: v.name for v in db.scalars(select(Village)).all()}
    buckets: dict[str, dict[str, Any]] = {}
    for inv in db.scalars(select(Invoice).options(joinedload(Invoice.payments))).all():
        name = villages.get(inv.village_id, "Unknown")
        paid = sum(float(p.amount) for p in inv.payments if p.mode in ("cash", "upi"))
        due = max(0.0, float(inv.total) - paid)
        b = buckets.setdefault(name, {"village": name, "billed": 0.0, "paid": 0.0, "due": 0.0, "invoice_count": 0})
        b["billed"] = round(b["billed"] + float(inv.total), 2)
        b["paid"] = round(b["paid"] + paid, 2)
        b["due"] = round(b["due"] + due, 2)
        b["invoice_count"] += 1
    return sorted(buckets.values(), key=lambda x: x["due"], reverse=True)


def compute_machine_pnl(db: Session) -> list[dict[str, Any]]:
    """Compare each machine's income against diesel cost and hours to spot idle or unprofitable assets."""
    machines = list(db.scalars(select(Machine)).all())
    jobs = list(db.scalars(select(Job).where(Job.status.in_(["closed", "verified", "flagged"]))).all())
    inv_map = {inv.job_id: float(inv.total) for inv in db.scalars(select(Invoice)).all() if inv.job_id}
    inc, hrs, cnt, fuel = {}, {}, {}, {}
    for j in jobs:
        inc[j.machine_id] = inc.get(j.machine_id, 0.0) + inv_map.get(j.id, 0.0)
        hrs[j.machine_id] = hrs.get(j.machine_id, 0.0) + max(0.0, (j.end_meter or 0.0) - (j.start_meter or 0.0))
        cnt[j.machine_id] = cnt.get(j.machine_id, 0) + 1
        fuel[j.machine_id] = fuel.get(j.machine_id, 0.0) + (j.diesel_litres or 0.0) * 96.0
    out = []
    for m in machines:
        income, cost, hours = round(inc.get(m.id, 0.0), 2), round(fuel.get(m.id, 0.0), 2), round(hrs.get(m.id, 0.0), 2)
        out.append({"machine_id": str(m.id), "code": m.code, "name": m.name, "type": m.type, "status": m.status, "jobs_completed": cnt.get(m.id, 0), "hours_worked": hours, "utilisation_pct": round(min(100.0, (hours / 8.0) * 100.0), 1), "income": income, "total_cost": cost, "net_profit": round(income - cost, 2), "service_due_soon": (m.service_due_hours - m.engine_hours) <= 25.0})
    return out


# --- Routes ---
@app.get("/health")
def health():
    """Quick liveness check for scripts and local smoke tests."""
    return {"status": "ok", "service": "dharti-os-api"}


@app.get("/villages")
def list_villages(db: Session = Depends(get_db)):
    """Return seeded villages with GPS coords and local bigha-to-acre conversion factor."""
    return [{"id": str(v.id), "name": v.name, "district": v.district, "bigha_to_acre": v.bigha_to_acre, "lat": v.lat, "lng": v.lng} for v in db.scalars(select(Village).order_by(Village.name.asc())).all()]


@app.post("/convert/bigha-to-acre")
def convert_bigha(body: BighaConvertRequest, db: Session = Depends(get_db)):
    """Convert local bigha measurements into acres using the district factor stored on villages."""
    row = db.scalar(select(Village).where(Village.district == body.district).limit(1))
    factor = row.bigha_to_acre if row else 0.619
    return {"district": body.district, "bigha": body.bigha, "bigha_to_acre": factor, "acres": round(body.bigha * factor, 3)}


@app.get("/farmers")
def list_farmers(db: Session = Depends(get_db)):
    """List farmers with their village, optional group rate, and plots for booking/tools UI."""
    rows = db.scalars(select(Farmer).options(joinedload(Farmer.village)).order_by(Farmer.name.asc())).all()
    fmap: dict[UUID, list[dict]] = {}
    for fld in db.scalars(select(Field)).all():
        fmap.setdefault(fld.farmer_id, []).append({"id": str(fld.id), "name": fld.name, "acres": fld.acres, "crop": fld.crop})
    return [{"id": str(f.id), "name": f.name, "phone": f.phone, "village": f.village.name if f.village else None, "group_name": f.group_name, "agreed_rate": float(f.agreed_rate) if f.agreed_rate else None, "fields": fmap.get(f.id, [])} for f in rows]


@app.get("/machines")
def list_machines(db: Session = Depends(get_db)):
    """List fleet status, engine hours, and rates so staff can monitor and mark breakdowns."""
    return [{"id": str(m.id), "code": m.code, "name": m.name, "type": m.type, "status": m.status, "engine_hours": m.engine_hours, "service_due_hours": m.service_due_hours, "rate": float(m.rate), "rate_unit": m.rate_unit} for m in db.scalars(select(Machine).order_by(Machine.code.asc())).all()]


@app.get("/operators")
def list_operators(db: Session = Depends(get_db)):
    """List operators with their skills and unavailable dates for dispatch checks."""
    return [{"id": str(o.id), "name": o.name, "phone": o.phone, "hourly_wage": float(o.hourly_wage), "skills": o.skills, "unavailable_dates": o.unavailable_dates, "is_active": o.is_active} for o in db.scalars(select(Operator).order_by(Operator.name.asc())).all()]


@app.post("/bookings")
def create_booking(body: BookingCreate, db: Session = Depends(get_db)):
    """Create a farmer booking, honour any group discount, and log a mock Hindi confirmation."""
    farmer = db.get(Farmer, body.farmer_id)
    if not farmer:
        raise HTTPException(status_code=404, detail="Farmer not found")
    agreed = farmer.agreed_rate if (farmer.agreed_rate is not None and (farmer.group_machine_type is None or farmer.group_machine_type == body.machine_type)) else None
    msg = hindi_confirmation(farmer.name, body.machine_type, body.requested_date, f"Rs {agreed}" if agreed else "")
    bk = Booking(farmer_id=farmer.id, field_id=body.field_id, machine_type=body.machine_type, requested_date=body.requested_date, estimated_hours=body.estimated_hours, status="pending", priority=body.priority, group_name=farmer.group_name if agreed else None, agreed_rate=agreed, source="api", confirmation_text=msg, notes=body.notes)
    db.add(bk)
    db.flush()
    mock_notify(farmer.phone, msg, channel="whatsapp")
    append_audit_entry(db, actor=farmer.phone, action="booking_created", entity_type="booking", entity_id=str(bk.id), payload={"machine_type": bk.machine_type, "requested_date": bk.requested_date.isoformat()})
    db.commit()
    return {"id": str(bk.id), "status": bk.status, "farmer_name": farmer.name, "agreed_rate": float(agreed) if agreed else None, "confirmation_text": msg, "mock_sent": True}


@app.post("/intake/missed-call")
def missed_call_intake(body: MissedCallIntake, db: Session = Depends(get_db)):
    """Turn a simulated IVR missed call into a draft booking with a mock Hindi SMS confirmation."""
    farmer = db.scalar(select(Farmer).where(Farmer.phone == body.phone))
    if not farmer:
        v = db.scalar(select(Village).limit(1))
        if not v:
            raise HTTPException(status_code=400, detail="No villages seeded yet")
        farmer = Farmer(village_id=v.id, name=f"Farmer {body.phone[-4:]}", phone=body.phone)
        db.add(farmer)
        db.flush()
    req_date = body.requested_date or date.today()
    msg = hindi_confirmation(farmer.name, body.machine_type, req_date)
    bk = Booking(farmer_id=farmer.id, machine_type=body.machine_type, requested_date=req_date, status="draft", source="missed_call", confirmation_text=msg)
    db.add(bk)
    db.flush()
    mock_notify(farmer.phone, msg, channel="ivr_sms")
    append_audit_entry(db, actor="ivr_webhook", action="missed_call_draft_created", entity_type="booking", entity_id=str(bk.id), payload={"phone": body.phone, "machine_type": body.machine_type})
    db.commit()
    return {"id": str(bk.id), "status": bk.status, "farmer_name": farmer.name, "confirmation_text": msg, "mock_sent": True}


@app.get("/queue")
def fair_queue(db: Session = Depends(get_db)):
    """Show farmers and staff the live wait-time-ordered fair queue with group rates."""
    return {"queue": get_fair_queue(db)}


@app.post("/schedule/run")
def run_scheduler(db: Session = Depends(get_db)):
    """Trigger greedy fair-queue assignment protected by Postgres GiST overlap checks."""
    return schedule_pending_bookings(db, actor="manual_trigger")


@app.post("/rain-event")
def rain_event(body: RainEventRequest, db: Session = Depends(get_db)):
    """Forecast rain demand shift with ML, hold weather-sensitive bookings, and re-solve the queue."""
    forecast = forecast_rain_demand(db, rainfall_mm=body.rainfall_mm, week=body.week, crop=body.crop)
    res = handle_rain_event(db, rainfall_mm=body.rainfall_mm, shift_days=body.shift_days)
    return {"forecast": forecast, **res}


@app.patch("/machines/{machine_id}/status")
def update_machine_status(machine_id: UUID, body: MachineStatusUpdate, db: Session = Depends(get_db)):
    """Update machine health; marking broken automatically re-solves displaced bookings and notifies farmers."""
    machine = db.get(Machine, machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Machine not found")
    if body.status == "broken":
        return handle_machine_breakdown(db, machine)
    machine.status = body.status
    append_audit_entry(db, actor="staff", action="machine_status_changed", entity_type="machine", entity_id=str(machine.id), payload={"code": machine.code, "status": body.status})
    db.commit()
    return {"machine_id": str(machine.id), "code": machine.code, "status": machine.status}


@app.get("/jobs")
def list_jobs(db: Session = Depends(get_db)):
    """Return jobs with machine, operator, farmer, anomaly flag, and hash status for the Operator and Verify screens."""
    rows = db.scalars(select(Job).options(joinedload(Job.machine), joinedload(Job.operator), joinedload(Job.booking).joinedload(Booking.farmer).joinedload(Farmer.village), joinedload(Job.booking).joinedload(Booking.field)).order_by(Job.created_at.desc())).all()
    return [{"id": str(j.id), "status": j.status, "machine_code": j.machine.code if j.machine else None, "machine_type": j.machine.type if j.machine else None, "operator_name": j.operator.name if j.operator else None, "farmer_name": j.booking.farmer.name if j.booking and j.booking.farmer else None, "village": j.booking.farmer.village.name if j.booking and j.booking.farmer and j.booking.farmer.village else None, "planned_acres": j.booking.field.acres if j.booking and j.booking.field else None, "start_meter": j.start_meter, "end_meter": j.end_meter, "area_acres": j.area_acres, "diesel_litres": j.diesel_litres, "flagged": j.flagged, "reason": j.reason, "record_hash": j.record_hash, "tx_hash": j.tx_hash} for j in rows]


@app.post("/jobs/{job_id}/start")
def start_job(job_id: UUID, body: JobStartRequest, db: Session = Depends(get_db)):
    """Record start meter and timestamp before field work begins."""
    job = db.scalar(select(Job).options(joinedload(Job.booking), joinedload(Job.assignment)).where(Job.id == job_id))
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    job.start_meter = body.start_meter
    job.started_at = datetime.now(timezone.utc)
    job.status = "started"
    job.booking.status = "in_progress"
    job.assignment.status = "active"
    append_audit_entry(db, actor=str(job.operator_id), action="job_started", entity_type="job", entity_id=str(job.id), payload={"start_meter": job.start_meter})
    db.commit()
    return {"job_id": str(job.id), "status": job.status, "start_meter": job.start_meter}


@app.post("/jobs/{job_id}/close")
def close_job(job_id: UUID, body: JobCloseRequest, db: Session = Depends(get_db)):
    """Verify farmer OTP, measure acres, run ML anomaly check, sign & hash record, anchor on-chain, and bill 0% GST."""
    if body.farmer_otp != MOCK_FARMER_OTP:
        raise HTTPException(status_code=400, detail="Invalid farmer OTP (use mock OTP 123456)")
    job = db.scalar(select(Job).options(joinedload(Job.booking).joinedload(Booking.field), joinedload(Job.assignment), joinedload(Job.machine)).where(Job.id == job_id))
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.start_meter is None:
        job.start_meter = job.machine.engine_hours if job.machine else 0.0
    if body.end_meter < job.start_meter:
        raise HTTPException(status_code=400, detail="end_meter cannot be less than start_meter")

    acres = body.area_acres
    if body.polygon:
        try:
            acres = polygon_acres(body.polygon)
            job.polygon = body.polygon
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    if not acres:
        acres = job.booking.field.acres if job.booking and job.booking.field else 2.0

    # Hash and store field photo locally (only SHA-256 ever goes on-chain)
    Path(UPLOAD_DIR).mkdir(parents=True, exist_ok=True)
    photo_bytes = base64.b64decode(body.photo_base64.split(",")[-1]) if body.photo_base64 else f"mock-photo-{job.id}".encode("utf-8")
    photo_sha = sha256_hex(photo_bytes)
    photo_key = f"job_{job.id}_{photo_sha[:12]}.jpg"
    (Path(UPLOAD_DIR) / photo_key).write_bytes(photo_bytes)

    now = datetime.now(timezone.utc)
    job.started_at = job.started_at or now
    job.end_meter, job.closed_at, job.area_acres, job.diesel_litres = body.end_meter, now, round(float(acres), 3), float(body.diesel_litres)
    job.photo_key, job.photo_sha256, job.farmer_otp_confirmed = photo_key, photo_sha, True
    job.farmer_sig = f"otp-confirmed:{sha256_hex(f'{job.id}:{body.farmer_otp}:{now.isoformat()}')[:16]}"

    meter_delta = round(job.end_meter - job.start_meter, 3)
    clock_hours = max(meter_delta, (now - job.started_at).total_seconds() / 3600.0)
    anomaly = check_job_anomaly(db, hours=clock_hours, acres=job.area_acres, diesel_litres=job.diesel_litres, meter_delta=meter_delta)
    job.flagged = anomaly["flagged"]
    job.reason = anomaly["reason"] if anomaly["flagged"] else None

    record_hash = compute_record_hash(build_job_canonical_payload(job))
    sig_hex, signer_addr = sign_hash_secp256k1(record_hash)
    job.record_hash, job.operator_sig = record_hash, sig_hex
    job.status = "flagged" if job.flagged else "verified"

    chain_res = anchor_record_hash(record_hash)
    job.tx_hash = chain_res.get("tx_hash")

    if job.machine:
        job.machine.engine_hours = max(job.machine.engine_hours, job.end_meter)
    job.booking.status, job.assignment.status = "completed", "completed"
    db.flush()
    inv = create_invoice_for_job(db, job, actor="job_close")
    append_audit_entry(db, actor=signer_addr, action="job_closed_and_signed", entity_type="job", entity_id=str(job.id), payload={"record_hash": record_hash, "tx_hash": job.tx_hash, "flagged": job.flagged, "reason": job.reason})
    db.commit()
    return {"job_id": str(job.id), "status": job.status, "area_acres": job.area_acres, "meter_delta": meter_delta, "record_hash": record_hash, "operator_sig": sig_hex, "chain": chain_res, "anomaly": anomaly, "invoice_no": inv.invoice_no, "invoice_total": float(inv.total), "gst": 0.0}


@app.get("/tools/board")
def tools_board(db: Session = Depends(get_db)):
    """Show which tools are available, who holds each loaned tool, and who is overdue."""
    tools = db.scalars(select(Tool).order_by(Tool.code.asc())).all()
    loans = {ln.tool_id: ln for ln in db.scalars(select(ToolLoan).options(joinedload(ToolLoan.farmer)).where(ToolLoan.status == "out")).all()}
    now = datetime.now(timezone.utc)
    board = []
    for t in tools:
        ln = loans.get(t.id)
        late = bool(ln and now > ln.due_at)
        board.append({"id": str(t.id), "code": t.code, "name": t.name, "status": t.status, "condition": t.condition, "daily_rate": float(t.daily_rate), "deposit_amount": float(t.deposit_amount), "borrower": ln.farmer.name if ln and ln.farmer else None, "due_at": ln.due_at.isoformat() if ln else None, "is_late": late, "late_days": math.ceil((now - ln.due_at).total_seconds() / 86400.0) if late and ln else 0})
    return {"tools": board}


@app.post("/tools/{tool_id}/checkout")
def checkout_tool(tool_id: UUID, body: ToolCheckoutRequest, db: Session = Depends(get_db)):
    """Hand out a small tool and hold the standard Rs 1000 refundable deposit."""
    tool = db.get(Tool, tool_id)
    farmer = db.get(Farmer, body.farmer_id)
    if not tool or not farmer:
        raise HTTPException(status_code=404, detail="Tool or farmer not found")
    if tool.status != "available":
        raise HTTPException(status_code=409, detail=f"Tool not available ({tool.status})")
    now = datetime.now(timezone.utc)
    due = now + timedelta(days=max(1, body.days))
    ln = ToolLoan(tool_id=tool.id, farmer_id=farmer.id, checked_out_at=now, due_at=due, condition_out=body.condition_out, deposit_held=tool.deposit_amount, rent_amount=tool.daily_rate * Decimal(max(1, body.days)), status="out")
    tool.status = "loaned"
    db.add(ln)
    db.flush()
    append_audit_entry(db, actor="staff", action="tool_checked_out", entity_type="tool_loan", entity_id=str(ln.id), payload={"tool_code": tool.code, "farmer": farmer.name})
    db.commit()
    return {"loan_id": str(ln.id), "tool_code": tool.code, "farmer_name": farmer.name, "deposit_held": float(ln.deposit_held), "due_at": due.isoformat()}


@app.post("/tools/{tool_id}/checkin")
def checkin_tool(tool_id: UUID, body: ToolCheckinRequest, db: Session = Depends(get_db)):
    """Receive a returned tool, deduct late fees and damage from the deposit, and mark condition."""
    tool = db.get(Tool, tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="Tool not found")
    ln = db.scalar(select(ToolLoan).where(ToolLoan.tool_id == tool.id, ToolLoan.status == "out").order_by(ToolLoan.created_at.desc()))
    if not ln:
        raise HTTPException(status_code=404, detail="No active loan for this tool")
    ret = body.returned_at or datetime.now(timezone.utc)
    s = compute_tool_settlement(daily_rate=tool.daily_rate, deposit_held=ln.deposit_held, late_fee_per_day=tool.late_fee_per_day, checked_out_at=ln.checked_out_at, due_at=ln.due_at, returned_at=ret, damage_deduction=body.damage_deduction)
    ln.returned_at, ln.condition_in, ln.rent_amount, ln.late_fee, ln.damage_deduction, ln.deposit_refund, ln.status = ret, body.condition_in, s["rent_amount"], s["late_fee"], s["damage_deduction"], s["deposit_refund"], "returned"
    tool.condition, tool.status = body.condition_in, ("damaged" if body.condition_in == "damaged" else "available")
    append_audit_entry(db, actor="staff", action="tool_checked_in", entity_type="tool_loan", entity_id=str(ln.id), payload={"tool_code": tool.code, "late_fee": float(ln.late_fee), "damage": float(ln.damage_deduction), "refund": float(ln.deposit_refund)})
    db.commit()
    return {"loan_id": str(ln.id), "tool_code": tool.code, "late_days": int(s["late_days"]), "late_fee": float(ln.late_fee), "damage_deduction": float(ln.damage_deduction), "deposit_refund": float(ln.deposit_refund), "status": tool.status}


@app.post("/invoices/from-job/{job_id}")
def invoice_from_job(job_id: UUID, db: Session = Depends(get_db)):
    """Manually trigger or fetch the 0%-GST invoice for a closed job."""
    job = db.scalar(select(Job).options(joinedload(Job.booking)).where(Job.id == job_id))
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    inv = create_invoice_for_job(db, job, actor="manual_billing")
    db.commit()
    return {"invoice_id": str(inv.id), "invoice_no": inv.invoice_no, "total": float(inv.total), "gst_rate": 0.0, "status": inv.status}


@app.post("/payments")
def record_payment(body: PaymentCreate, db: Session = Depends(get_db)):
    """Record cash, UPI, or deferred payment against an invoice and update its paid status."""
    inv = db.get(Invoice, body.invoice_id)
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    pay = Payment(invoice_id=inv.id, amount=body.amount, mode=body.mode, reference=body.reference, paid_at=datetime.now(timezone.utc))
    db.add(pay)
    db.flush()
    if body.mode == "deferred":
        inv.status = "deferred"
    else:
        paid_total = Decimal(str(db.scalar(select(func.coalesce(func.sum(Payment.amount), 0)).where(Payment.invoice_id == inv.id, Payment.mode.in_(["cash", "upi"])))))
        inv.status = "paid" if paid_total >= inv.total else ("partial" if paid_total > 0 else "unpaid")
    append_audit_entry(db, actor="staff", action="payment_recorded", entity_type="payment", entity_id=str(pay.id), payload={"invoice_id": str(inv.id), "amount": float(body.amount), "mode": body.mode})
    db.commit()
    return {"payment_id": str(pay.id), "invoice_status": inv.status, "amount": float(body.amount), "mode": body.mode}


@app.get("/billing/dues-by-village")
def dues_by_village(db: Session = Depends(get_db)):
    """Return village-wise billed/paid/due totals for field recovery."""
    return {"villages": compute_dues_by_village(db)}


@app.get("/billing/operator-pay")
def operator_pay(db: Session = Depends(get_db)):
    """Calculate each operator's payout strictly from completed meter hours."""
    ops = list(db.scalars(select(Operator)).all())
    hrs, cnt = {}, {}
    for j in db.scalars(select(Job).where(Job.status.in_(["closed", "verified", "flagged"]))).all():
        hrs[j.operator_id] = hrs.get(j.operator_id, 0.0) + max(0.0, (j.end_meter or 0.0) - (j.start_meter or 0.0))
        cnt[j.operator_id] = cnt.get(j.operator_id, 0) + 1
    out = [{"operator_id": str(o.id), "name": o.name, "jobs_completed": cnt.get(o.id, 0), "hours_worked": round(hrs.get(o.id, 0.0), 2), "hourly_wage": float(o.hourly_wage), "pay_due": round(hrs.get(o.id, 0.0) * float(o.hourly_wage), 2)} for o in ops]
    return {"operators": sorted(out, key=lambda x: x["pay_due"], reverse=True)}


@app.get("/billing/machine-pnl")
def machine_pnl(db: Session = Depends(get_db)):
    """Expose per-machine income, diesel cost, net profit, and utilisation."""
    return {"machines": compute_machine_pnl(db)}


@app.get("/dashboard/summary")
def dashboard_summary(db: Session = Depends(get_db)):
    """Aggregate KPIs for the owner dashboard in one round-trip."""
    pnl = compute_machine_pnl(db)
    dues = compute_dues_by_village(db)
    idle = [m for m in pnl if m["status"] == "available" and m["jobs_completed"] == 0]
    return {"total_income": round(sum(m["income"] for m in pnl), 2), "total_due": round(sum(d["due"] for d in dues), 2), "avg_utilisation_pct": round(sum(m["utilisation_pct"] for m in pnl) / len(pnl), 1) if pnl else 0.0, "total_machines": len(pnl), "idle_machines": idle, "income_per_machine": pnl, "dues_by_village": dues}


@app.get("/verify/audit")
def verify_audit(db: Session = Depends(get_db)):
    """Walk audit_log end-to-end and report green or the exact first tampered row ID."""
    return verify_audit_chain(db)


@app.get("/verify/job/{job_id}")
def verify_job(job_id: UUID, db: Session = Depends(get_db)):
    """Recompute a job's SHA-256 from live DB fields and compare it to both DB and JobAnchor.sol."""
    job = db.get(Job, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.record_hash:
        return {"job_id": str(job.id), "valid": False, "reason": "Job has not been closed/hashed yet"}
    recomputed = compute_record_hash(build_job_canonical_payload(job))
    db_match = recomputed == job.record_hash
    chain_check = verify_record_hash_on_chain(job.record_hash)
    chain_ok = True if not chain_check["checked"] else (chain_check["exists"] is True)
    return {"job_id": str(job.id), "valid": db_match and chain_ok, "db_hash_match": db_match, "stored_hash": job.record_hash, "recomputed_hash": recomputed, "tx_hash": job.tx_hash, "chain_verification": chain_check}
