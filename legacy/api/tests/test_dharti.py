"""5 focused pytest tests for Dharti OS core guarantees."""
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from psycopg.types.range import Range
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from app.main import compute_tool_settlement
from app.models import AdminSessionLocal, Assignment, AuditLog, Booking, Farmer, Job, Machine, Operator, SessionLocal
from app.scheduler import get_fair_queue, resolve_booking_rate
from app.trust import build_job_canonical_payload, compute_record_hash, verify_audit_chain


def _db_available() -> bool:
    """Skip Postgres-only tests cleanly when the local Docker DB is not running."""
    try:
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


requires_db = pytest.mark.skipif(not _db_available(), reason="Postgres not running on localhost:5432")


def test_deposit_and_late_fee():
    """Verify late days round up and late fee + damage come out of the Rs 1000 deposit."""
    out_at = datetime(2026, 7, 1, 9, 0, tzinfo=timezone.utc)
    due_at = out_at + timedelta(days=2)
    ret_at = due_at + timedelta(days=2, hours=1)  # 3 late days

    res = compute_tool_settlement(
        daily_rate=Decimal("300.00"),
        deposit_held=Decimal("1000.00"),
        late_fee_per_day=Decimal("150.00"),
        checked_out_at=out_at,
        due_at=due_at,
        returned_at=ret_at,
        damage_deduction=Decimal("250.00"),
    )
    assert res["rent_amount"] == Decimal("600.00")
    assert res["late_days"] == 3
    assert res["late_fee"] == Decimal("450.00")
    assert res["damage_deduction"] == Decimal("250.00")
    assert res["deposit_refund"] == Decimal("300.00")


def test_job_hash_verify():
    """Confirm that modifying a single meter reading breaks the job's SHA-256 fingerprint."""
    job = Job(
        id=uuid.uuid4(),
        assignment_id=uuid.uuid4(),
        booking_id=uuid.uuid4(),
        machine_id=uuid.uuid4(),
        operator_id=uuid.uuid4(),
        start_meter=100.0,
        end_meter=103.5,
        polygon={"type": "Polygon", "coordinates": [[[75.85, 22.71], [75.86, 22.71], [75.86, 22.72], [75.85, 22.71]]]},
        area_acres=2.5,
        diesel_litres=10.0,
        photo_sha256="a" * 64,
        farmer_otp_confirmed=True,
        started_at=datetime(2026, 7, 1, 7, 0, tzinfo=timezone.utc),
        closed_at=datetime(2026, 7, 1, 10, 30, tzinfo=timezone.utc),
    )
    stored = compute_record_hash(build_job_canonical_payload(job))
    assert compute_record_hash(build_job_canonical_payload(job)) == stored
    job.end_meter = 110.0
    assert compute_record_hash(build_job_canonical_payload(job)) != stored


@requires_db
def test_no_double_booking():
    """Prove Postgres GiST exclusion constraints reject overlapping machine or operator slots."""
    with SessionLocal() as db:
        bookings = list(db.scalars(select(Booking).limit(2)).all())
        machines = list(db.scalars(select(Machine).limit(2)).all())
        operators = list(db.scalars(select(Operator).limit(2)).all())
        t0 = datetime(2030, 1, 10, 8, 0, tzinfo=timezone.utc)
        t1, t_ov, t2 = t0 + timedelta(hours=3), t0 + timedelta(hours=1), t0 + timedelta(hours=4)

        with AdminSessionLocal() as adm:
            adm.execute(text("DELETE FROM assignments WHERE slot && tstzrange('2030-01-09'::timestamptz, '2030-01-12'::timestamptz)"))
            adm.commit()

        db.add(Assignment(booking_id=bookings[0].id, machine_id=machines[0].id, operator_id=operators[0].id, slot=Range(t0, t1, bounds="[)"), status="scheduled"))
        db.flush()

        with pytest.raises(IntegrityError):
            with db.begin_nested():
                db.add(Assignment(booking_id=bookings[1].id, machine_id=machines[0].id, operator_id=operators[1].id, slot=Range(t_ov, t2, bounds="[)"), status="scheduled"))
                db.flush()

        with pytest.raises(IntegrityError):
            with db.begin_nested():
                db.add(Assignment(booking_id=bookings[1].id, machine_id=machines[1].id, operator_id=operators[0].id, slot=Range(t_ov, t2, bounds="[)"), status="scheduled"))
                db.flush()
        db.rollback()


@requires_db
def test_fair_queue_order():
    """Ensure the queue stays strictly ordered by priority and wait time and honours group rates."""
    with SessionLocal() as db:
        q = get_fair_queue(db)
        assert len(q) >= 2
        assert [(x["priority"], x["created_at"]) for x in q] == sorted((x["priority"], x["created_at"]) for x in q)

        bk = db.scalar(select(Booking).where(Booking.agreed_rate.is_not(None)).limit(1))
        if bk:
            farmer = db.get(Farmer, bk.farmer_id)
            machine = db.scalar(select(Machine).where(Machine.type == bk.machine_type).limit(1))
            if farmer and machine:
                assert resolve_booking_rate(db, bk, machine) == bk.agreed_rate


@requires_db
def test_hash_chain_tamper_detection():
    """Verify dharti_app cannot edit audit_log and that superuser edits turn verify_audit_chain red."""
    with SessionLocal() as db:
        row = db.scalar(select(AuditLog).order_by(AuditLog.id.asc()).limit(1))
        assert row is not None
        with pytest.raises(ProgrammingError):
            db.execute(text("UPDATE audit_log SET actor = 'hacker' WHERE id = :id"), {"id": row.id})
            db.flush()
        db.rollback()
        assert verify_audit_chain(db)["valid"] is True

    with AdminSessionLocal() as adm:
        row = adm.scalar(select(AuditLog).order_by(AuditLog.id.desc()).limit(1))
        orig = row.actor
        try:
            adm.execute(text("UPDATE audit_log SET actor = 'tampered' WHERE id = :id"), {"id": row.id})
            adm.commit()
            with SessionLocal() as db:
                res = verify_audit_chain(db)
                assert res["valid"] is False and res["broken_at_id"] == row.id
        finally:
            adm.execute(text("UPDATE audit_log SET actor = :a WHERE id = :id"), {"a": orig, "id": row.id})
            adm.commit()
