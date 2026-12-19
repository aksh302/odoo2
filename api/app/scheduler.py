"""Greedy fair-queue scheduler protected by PostgreSQL GiST exclusion constraints."""
import logging
import math
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any

from psycopg.types.range import Range
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.models import Assignment, Booking, Farmer, Field, Job, Machine, Operator, Village
from app.trust import append_audit_entry

logger = logging.getLogger("dharti.scheduler")


def mock_notify(phone: str, message: str, channel: str = "sms") -> dict[str, str]:
    """Simulate WhatsApp/SMS delivery in logs so the demo shows notifications without paid APIs."""
    logger.info("[MOCK %s] -> %s: %s", channel.upper(), phone, message)
    print(f"[MOCK {channel.upper()}] -> {phone}: {message}")
    return {"channel": channel, "to": phone, "message": message, "status": "mock_sent"}


def _travel_minutes(db: Session, from_village_id: Any, to_village_id: Any) -> int:
    """Estimate tractor road travel time from village GPS coords so we avoid a 1,560-row matrix table."""
    if not from_village_id or not to_village_id or from_village_id == to_village_id:
        return 0
    v1 = db.get(Village, from_village_id)
    v2 = db.get(Village, to_village_id)
    if not v1 or not v2:
        return 30
    dlat = math.radians(v2.lat - v1.lat)
    dlng = math.radians(v2.lng - v1.lng)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(v1.lat)) * math.cos(math.radians(v2.lat)) * math.sin(dlng / 2) ** 2
    km = 2 * 6371.0 * math.asin(math.sqrt(a))
    return max(10, int(round((km / 22.0) * 60)))


def _machine_free(db: Session, machine_id: Any, start_dt: datetime, end_dt: datetime) -> bool:
    """Pre-check overlap in SQL to pick a valid machine before relying on the GiST constraint safety net."""
    slot = Range(start_dt, end_dt, bounds="[)")
    return db.scalar(
        select(Assignment.id).where(
            Assignment.machine_id == machine_id,
            Assignment.status != "cancelled",
            Assignment.slot.op("&&")(slot),
        )
    ) is None


def _operator_free(db: Session, op: Operator, target_date: date, start_dt: datetime, end_dt: datetime) -> bool:
    """Skip operators marked unavailable on that date or already booked in an overlapping slot."""
    if target_date.isoformat() in (op.unavailable_dates or []):
        return False
    slot = Range(start_dt, end_dt, bounds="[)")
    return db.scalar(
        select(Assignment.id).where(
            Assignment.operator_id == op.id,
            Assignment.status != "cancelled",
            Assignment.slot.op("&&")(slot),
        )
    ) is None


def resolve_booking_rate(db: Session, booking: Booking, machine: Machine) -> Decimal:
    """Honour a farmer group's agreed discount rate before falling back to the standard machine rate."""
    if booking.agreed_rate is not None:
        return booking.agreed_rate
    farmer = db.get(Farmer, booking.farmer_id)
    if farmer and farmer.agreed_rate is not None and (farmer.group_machine_type is None or farmer.group_machine_type == machine.type):
        return farmer.agreed_rate
    return machine.rate


def _find_slot(db: Session, booking: Booking, target_date: date) -> tuple[Machine, Operator, datetime, datetime, int] | None:
    """Pick the closest free machine and skilled operator for a given date (simple greedy search)."""
    target_village_id = None
    if booking.field_id:
        fld = db.get(Field, booking.field_id)
        target_village_id = fld.village_id if fld else None
    if not target_village_id:
        farmer = db.get(Farmer, booking.farmer_id)
        target_village_id = farmer.village_id if farmer else None

    machines = list(db.scalars(select(Machine).where(Machine.type == booking.machine_type, Machine.status.in_(["available", "busy"]))).all())
    if not machines:
        return None
    machines.sort(key=lambda m: _travel_minutes(db, m.current_village_id, target_village_id))

    ops = [op for op in db.scalars(select(Operator).where(Operator.is_active.is_(True))).all() if booking.machine_type in (op.skills or [])]
    if not ops:
        return None

    duration_mins = max(60, int(round((booking.estimated_hours or 2.0) * 60)))
    day_start = datetime.combine(target_date, time(7, 0), tzinfo=timezone.utc)
    for hour_offset in range(0, 11):
        for machine in machines:
            travel_mins = _travel_minutes(db, machine.current_village_id, target_village_id)
            start_dt = day_start + timedelta(hours=hour_offset)
            end_dt = start_dt + timedelta(minutes=duration_mins + travel_mins)
            if not _machine_free(db, machine.id, start_dt, end_dt):
                continue
            for op in ops:
                if _operator_free(db, op, target_date, start_dt, end_dt):
                    return machine, op, start_dt, end_dt, travel_mins
    return None


def schedule_pending_bookings(db: Session, *, actor: str = "scheduler") -> dict[str, Any]:
    """Assign pending bookings oldest-first (fair queue) and let Postgres block any race-condition overlaps."""
    pending = list(
        db.scalars(
            select(Booking)
            .where(Booking.status == "pending", Booking.rain_hold.is_(False))
            .order_by(Booking.priority.asc(), Booking.created_at.asc())
        ).all()
    )
    assigned, unassigned = [], []

    for bk in pending:
        placed = False
        for day_shift in range(0, 3):
            cand = _find_slot(db, bk, bk.requested_date + timedelta(days=day_shift))
            if cand is None:
                continue
            machine, op, start_dt, end_dt, travel_mins = cand
            try:
                with db.begin_nested():
                    asn = Assignment(
                        booking_id=bk.id,
                        machine_id=machine.id,
                        operator_id=op.id,
                        slot=Range(start_dt, end_dt, bounds="[)"),
                        travel_minutes=travel_mins,
                        status="scheduled",
                    )
                    db.add(asn)
                    db.flush()
                    bk.status = "assigned"
                    bk.agreed_rate = resolve_booking_rate(db, bk, machine)
                    job = Job(assignment_id=asn.id, booking_id=bk.id, machine_id=machine.id, operator_id=op.id, status="assigned")
                    db.add(job)
                    db.flush()
                assigned.append(
                    {
                        "booking_id": str(bk.id),
                        "job_id": str(job.id),
                        "machine_code": machine.code,
                        "operator_name": op.name,
                        "start": start_dt.isoformat(),
                        "end": end_dt.isoformat(),
                        "travel_minutes": travel_mins,
                    }
                )
                placed = True
                break
            except IntegrityError:
                # Exclusion constraint rejected a concurrent overlap; keep searching for the next free slot.
                continue
        if not placed:
            unassigned.append(str(bk.id))

    append_audit_entry(
        db,
        actor=actor,
        action="schedule_run",
        entity_type="scheduler",
        entity_id="fair_queue",
        payload={"assigned_count": len(assigned), "unassigned_count": len(unassigned)},
    )
    db.commit()
    return {"assigned": assigned, "unassigned": unassigned}


def get_fair_queue(db: Session) -> list[dict[str, Any]]:
    """Return active/waiting bookings ordered by priority and wait time so farmers see transparent order."""
    rows = list(
        db.scalars(
            select(Booking)
            .options(joinedload(Booking.farmer).joinedload(Farmer.village), joinedload(Booking.field))
            .where(Booking.status.in_(["draft", "pending", "assigned", "rain_hold"]))
            .order_by(Booking.priority.asc(), Booking.created_at.asc())
        ).all()
    )
    now = datetime.now(timezone.utc)
    out = []
    for idx, bk in enumerate(rows, start=1):
        asn = db.scalar(
            select(Assignment)
            .options(joinedload(Assignment.machine), joinedload(Assignment.operator))
            .where(Assignment.booking_id == bk.id, Assignment.status != "cancelled")
            .limit(1)
        )
        out.append(
            {
                "position": idx,
                "booking_id": str(bk.id),
                "farmer_name": bk.farmer.name if bk.farmer else "Unknown",
                "village": bk.farmer.village.name if bk.farmer and bk.farmer.village else None,
                "field_acres": bk.field.acres if bk.field else None,
                "machine_type": bk.machine_type,
                "requested_date": bk.requested_date.isoformat(),
                "status": bk.status,
                "priority": bk.priority,
                "rain_hold": bk.rain_hold,
                "group_name": bk.group_name or (bk.farmer.group_name if bk.farmer else None),
                "agreed_rate": float(bk.agreed_rate) if bk.agreed_rate is not None else (float(bk.farmer.agreed_rate) if bk.farmer and bk.farmer.agreed_rate is not None else None),
                "waiting_minutes": max(0, int((now - bk.created_at).total_seconds() // 60)),
                "created_at": bk.created_at.isoformat(),
                "machine_code": asn.machine.code if asn and asn.machine else None,
                "operator_name": asn.operator.name if asn and asn.operator else None,
            }
        )
    return out


def handle_rain_event(db: Session, *, rainfall_mm: float, shift_days: int = 1, actor: str = "staff") -> dict[str, Any]:
    """Pause harvest/sowing on heavy rain, push bookings forward, and re-solve the entire queue."""
    heavy_rain = rainfall_mm >= 15.0
    affected = list(db.scalars(select(Booking).where(Booking.status.in_(["pending", "assigned"]))).all())
    cancelled = 0
    for bk in affected:
        if bk.status == "assigned":
            for asn in db.scalars(select(Assignment).where(Assignment.booking_id == bk.id, Assignment.status == "scheduled")).all():
                asn.status = "cancelled"
                cancelled += 1
        bk.requested_date = bk.requested_date + timedelta(days=shift_days)
        if heavy_rain and bk.machine_type in ("combine_harvester", "straw_reaper", "seed_drill"):
            bk.rain_hold = True
            bk.status = "rain_hold"
        else:
            bk.rain_hold = False
            bk.status = "pending"

    db.flush()
    append_audit_entry(
        db,
        actor=actor,
        action="rain_event",
        entity_type="scheduler",
        entity_id="weather",
        payload={"rainfall_mm": rainfall_mm, "shift_days": shift_days, "affected_bookings": len(affected), "cancelled": cancelled},
    )
    db.commit()
    resolved = schedule_pending_bookings(db, actor="rain_event_resolve")
    return {"rainfall_mm": rainfall_mm, "heavy_rain": heavy_rain, "shift_days": shift_days, "affected_bookings": len(affected), "cancelled_assignments": cancelled, "resolved": resolved}


def handle_machine_breakdown(db: Session, machine: Machine, *, actor: str = "staff") -> dict[str, Any]:
    """Bump displaced farmers to priority 50 when a machine breaks, re-solve, and send mock SMS alerts."""
    machine.status = "broken"
    asns = list(
        db.scalars(
            select(Assignment)
            .options(joinedload(Assignment.booking).joinedload(Booking.farmer))
            .where(Assignment.machine_id == machine.id, Assignment.status == "scheduled")
        ).all()
    )
    displaced: list[str] = []
    for asn in asns:
        asn.status = "cancelled"
        asn.booking.status = "pending"
        asn.booking.priority = min(asn.booking.priority, 50)
        displaced.append(str(asn.booking.id))

    db.flush()
    append_audit_entry(
        db,
        actor=actor,
        action="machine_broken",
        entity_type="machine",
        entity_id=str(machine.id),
        payload={"machine_code": machine.code, "displaced_bookings": displaced},
    )
    db.commit()

    resolved = schedule_pending_bookings(db, actor="breakdown_resolve")
    assigned_ids = {a["booking_id"] for a in resolved["assigned"]}
    notifications = []
    for asn in asns:
        f = asn.booking.farmer
        if f:
            state = "re-assigned" if str(asn.booking.id) in assigned_ids else "waiting_in_priority_queue"
            msg = f"नमस्ते {f.name}, मशीन {machine.code} में खराबी के कारण आपकी बुकिंग री-शेड्यूल की जा रही है ({state})। - धरती एग्री रेंटल्स"
            notifications.append(mock_notify(f.phone, msg, channel="sms"))

    return {"machine_id": str(machine.id), "machine_code": machine.code, "status": "broken", "displaced_bookings": displaced, "notifications_sent": notifications, "resolved": resolved}
