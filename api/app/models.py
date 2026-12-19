"""Database setup, shared settings, and 15 SQLAlchemy models for Dharti OS (no PostGIS, no Alembic)."""
import os
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    create_engine,
    text,
)
from sqlalchemy.dialects.postgresql import ExcludeConstraint, JSONB, TSTZRANGE, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship, sessionmaker

ROOT_DIR = Path(__file__).resolve().parents[2]
load_dotenv(ROOT_DIR / ".env")

# Runtime settings loaded straight from .env so we do not need a separate config module.
DATABASE_URL = os.getenv("DATABASE_URL", "postgresql+psycopg://dharti_app:dharti_app_pass@localhost:5432/dharti")
ADMIN_DATABASE_URL = os.getenv("ADMIN_DATABASE_URL", "postgresql+psycopg://postgres:postgres@localhost:5432/dharti")
MOCK_FARMER_OTP = os.getenv("MOCK_FARMER_OTP", "123456")
CHAIN_RPC_URL = os.getenv("CHAIN_RPC_URL", "http://127.0.0.1:8545")
CHAIN_CONTRACT_ADDRESS = os.getenv("CHAIN_CONTRACT_ADDRESS", "")
CHAIN_PRIVATE_KEY = os.getenv("CHAIN_PRIVATE_KEY", "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80")
CHAIN_ENABLED = os.getenv("CHAIN_ENABLED", "false").lower() == "true"
DEFAULT_OPERATOR_PRIVKEY = os.getenv(
    "DEFAULT_OPERATOR_PRIVKEY", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
)
UPLOAD_DIR = os.getenv("UPLOAD_DIR", str(ROOT_DIR / "api" / "uploads"))
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]

engine = create_engine(DATABASE_URL, pool_pre_ping=True, future=True)
admin_engine = create_engine(ADMIN_DATABASE_URL, pool_pre_ping=True, future=True)

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
AdminSessionLocal = sessionmaker(bind=admin_engine, autoflush=False, autocommit=False, expire_on_commit=False)


class Base(DeclarativeBase):
    """Shared base class that stamps created_at on every table for auditability."""

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        server_default=text("now()"),
    )


def get_db():
    """Yield a restricted dharti_app DB session per request so routes cannot alter audit_log."""
    db: Session = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """Create tables with btree_gist and lock audit_log to INSERT+SELECT for the app role."""
    with admin_engine.begin() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS btree_gist"))
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS pgcrypto"))
        Base.metadata.create_all(bind=conn)
        conn.execute(
            text(
                """
                DO $$
                BEGIN
                    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'dharti_app') THEN
                        CREATE ROLE dharti_app LOGIN PASSWORD 'dharti_app_pass';
                    END IF;
                END
                $$;
                """
            )
        )
        conn.execute(text("GRANT USAGE ON SCHEMA public TO dharti_app"))
        conn.execute(text("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dharti_app"))
        conn.execute(text("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dharti_app"))
        # Prevent even a compromised API server from rewriting or deleting audit history.
        conn.execute(text("REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM dharti_app"))
        conn.execute(text("GRANT SELECT, INSERT ON TABLE audit_log TO dharti_app"))


# 1. villages (carries district bigha->acre conversion factor directly)
class Village(Base):
    __tablename__ = "villages"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    district: Mapped[str] = mapped_column(String(80), nullable=False, default="Indore")
    bigha_to_acre: Mapped[float] = mapped_column(Float, nullable=False, default=0.619)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)


# 2. farmers (includes optional group discount fields inline to avoid a separate groups table)
class Farmer(Base):
    __tablename__ = "farmers"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    village_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("villages.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    phone: Mapped[str] = mapped_column(String(20), nullable=False, unique=True, index=True)
    group_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    agreed_rate: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    group_machine_type: Mapped[str | None] = mapped_column(String(40), nullable=True)

    village: Mapped["Village"] = relationship()


# 3. fields (polygon stored as GeoJSON JSONB instead of PostGIS geometry)
class Field(Base):
    __tablename__ = "fields"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    farmer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("farmers.id"), nullable=False, index=True)
    village_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("villages.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False, default="Main Field")
    polygon: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    acres: Mapped[float] = mapped_column(Float, nullable=False)
    original_bigha: Mapped[float | None] = mapped_column(Float, nullable=True)
    crop: Mapped[str] = mapped_column(String(60), nullable=False, default="soybean")


# 4. machines
class Machine(Base):
    __tablename__ = "machines"
    __table_args__ = (
        CheckConstraint("status IN ('available','busy','maintenance','broken')", name="ck_machines_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    engine_hours: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    service_due_hours: Mapped[float] = mapped_column(Float, nullable=False, default=250.0)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="available", index=True)
    rate: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    rate_unit: Mapped[str] = mapped_column(String(20), nullable=False, default="hour")
    current_village_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("villages.id"), nullable=True)


# 5. operators (unavailable_dates stored as JSON list of ISO date strings)
class Operator(Base):
    __tablename__ = "operators"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    phone: Mapped[str] = mapped_column(String(20), nullable=False, unique=True)
    hourly_wage: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("120.00"))
    pubkey_address: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    skills: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    unavailable_dates: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    base_village_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("villages.id"), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


# 6. bookings
class Booking(Base):
    __tablename__ = "bookings"
    __table_args__ = (
        CheckConstraint(
            "status IN ('draft','pending','assigned','in_progress','completed','cancelled','rain_hold')",
            name="ck_bookings_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    farmer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("farmers.id"), nullable=False, index=True)
    field_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("fields.id"), nullable=True)
    machine_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    requested_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    estimated_hours: Mapped[float] = mapped_column(Float, nullable=False, default=2.0)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    rain_hold: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    group_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    agreed_rate: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    source: Mapped[str] = mapped_column(String(30), nullable=False, default="pwa")
    confirmation_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    farmer: Mapped["Farmer"] = relationship()
    field: Mapped["Field | None"] = relationship()


# 7. assignments (GiST exclusion guarantees zero double-bookings inside Postgres itself)
class Assignment(Base):
    __tablename__ = "assignments"
    __table_args__ = (
        CheckConstraint("status IN ('scheduled','active','completed','cancelled')", name="ck_assignments_status"),
        ExcludeConstraint(
            ("machine_id", "="),
            ("slot", "&&"),
            name="ex_assignments_machine_no_overlap",
            using="gist",
            where=text("status <> 'cancelled'"),
        ),
        ExcludeConstraint(
            ("operator_id", "="),
            ("slot", "&&"),
            name="ex_assignments_operator_no_overlap",
            using="gist",
            where=text("status <> 'cancelled'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    booking_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bookings.id"), nullable=False, index=True)
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), nullable=False, index=True)
    operator_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("operators.id"), nullable=False, index=True)
    slot = mapped_column(TSTZRANGE, nullable=False)
    travel_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="scheduled")

    booking: Mapped["Booking"] = relationship()
    machine: Mapped["Machine"] = relationship()
    operator: Mapped["Operator"] = relationship()


# 8. jobs (execution evidence, GeoJSON polygon, anomaly flag, signatures, hashes)
class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint("status IN ('assigned','started','closed','verified','flagged')", name="ck_jobs_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    assignment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("assignments.id"), nullable=False, unique=True)
    booking_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bookings.id"), nullable=False, index=True)
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), nullable=False)
    operator_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("operators.id"), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="assigned", index=True)
    start_meter: Mapped[float | None] = mapped_column(Float, nullable=True)
    end_meter: Mapped[float | None] = mapped_column(Float, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    polygon: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    area_acres: Mapped[float | None] = mapped_column(Float, nullable=True)
    diesel_litres: Mapped[float | None] = mapped_column(Float, nullable=True)
    photo_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    photo_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    farmer_otp_confirmed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    farmer_sig: Mapped[str | None] = mapped_column(Text, nullable=True)
    operator_sig: Mapped[str | None] = mapped_column(Text, nullable=True)
    record_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    tx_hash: Mapped[str | None] = mapped_column(String(80), nullable=True)
    flagged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)

    assignment: Mapped["Assignment"] = relationship()
    booking: Mapped["Booking"] = relationship()
    machine: Mapped["Machine"] = relationship()
    operator: Mapped["Operator"] = relationship()


# 9. tools
class Tool(Base):
    __tablename__ = "tools"
    __table_args__ = (
        CheckConstraint("status IN ('available','loaned','damaged','maintenance')", name="ck_tools_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    daily_rate: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("300.00"))
    deposit_amount: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("1000.00"))
    late_fee_per_day: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("150.00"))
    condition: Mapped[str] = mapped_column(String(40), nullable=False, default="good")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="available")


# 10. tool_loans
class ToolLoan(Base):
    __tablename__ = "tool_loans"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tool_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tools.id"), nullable=False, index=True)
    farmer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("farmers.id"), nullable=False, index=True)
    checked_out_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    returned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    condition_out: Mapped[str] = mapped_column(String(40), nullable=False, default="good")
    condition_in: Mapped[str | None] = mapped_column(String(40), nullable=True)
    deposit_held: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("1000.00"))
    rent_amount: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("0.00"))
    late_fee: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("0.00"))
    damage_deduction: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("0.00"))
    deposit_refund: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("0.00"))
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="out")

    tool: Mapped["Tool"] = relationship()
    farmer: Mapped["Farmer"] = relationship()


# 11. parts
class Part(Base):
    __tablename__ = "parts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    sku: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    stock: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    reorder_level: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    unit_cost: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("0.00"))


# 12. invoices (line items stored inline as JSON; machine hire has NO GST)
class Invoice(Base):
    __tablename__ = "invoices"
    __table_args__ = (
        CheckConstraint("status IN ('unpaid','partial','paid','deferred')", name="ck_invoices_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    invoice_no: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    booking_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bookings.id"), nullable=True)
    job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("jobs.id"), nullable=True, unique=True)
    farmer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("farmers.id"), nullable=False, index=True)
    village_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("villages.id"), nullable=True, index=True)
    items: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    subtotal: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    gst_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False, default=Decimal("0.00"))
    gst_amount: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("0.00"))
    total: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="unpaid")

    payments: Mapped[list["Payment"]] = relationship(back_populates="invoice")
    farmer: Mapped["Farmer"] = relationship()


# 13. payments
class Payment(Base):
    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint("mode IN ('cash','upi','deferred')", name="ck_payments_mode"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    invoice_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("invoices.id"), nullable=False, index=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    mode: Mapped[str] = mapped_column(String(20), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    paid_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    invoice: Mapped["Invoice"] = relationship(back_populates="payments")


# 14. finance_items (combines EMIs and government subsidies in one simple table)
class FinanceItem(Base):
    __tablename__ = "finance_items"
    __table_args__ = (
        CheckConstraint("kind IN ('emi','subsidy')", name="ck_finance_items_kind"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    machine_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("machines.id"), nullable=True)
    label: Mapped[str] = mapped_column(String(160), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    paid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


# 15. audit_log (INSERT+SELECT only for dharti_app; ML decisions are logged here too)
class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    actor: Mapped[str] = mapped_column(String(120), nullable=False)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(60), nullable=False)
    entity_id: Mapped[str] = mapped_column(String(80), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    prev_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
