-- Dharti OS initial PostgreSQL 16 schema (multi-tenant ready via tenant_id column, no RLS required).
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Tenants isolate rental hub organisations cleanly when scaling beyond Indore.
CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Users authenticate via OTP and drive role-based access control (owner/staff/operator/farmer/mechanic/bank).
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  phone text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','staff','operator','farmer','mechanic','bank')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- District conversion factors translate local bigha inputs into standard stored acres.
CREATE TABLE IF NOT EXISTS district_conversion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  district text NOT NULL UNIQUE,
  bigha_to_acre numeric(6,4) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Villages hold GPS coordinates for Haversine travel estimates and village-wise dues.
CREATE TABLE IF NOT EXISTS villages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  name text NOT NULL UNIQUE,
  district text NOT NULL DEFAULT 'Indore',
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Farmer groups store negotiated bulk rates (e.g. sarpanch/sangh discounts).
CREATE TABLE IF NOT EXISTS groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  name text NOT NULL UNIQUE,
  agreed_rate numeric(10,2) NOT NULL,
  machine_type text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Farmers store identity, consent flag for bank credit-passport sharing, and village/group links.
CREATE TABLE IF NOT EXISTS farmers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  user_id uuid REFERENCES users(id),
  village_id uuid NOT NULL REFERENCES villages(id),
  group_id uuid REFERENCES groups(id),
  name text NOT NULL,
  phone text NOT NULL UNIQUE,
  district text NOT NULL DEFAULT 'Indore',
  consent boolean NOT NULL DEFAULT false,
  consent_updated_at timestamptz,
  trust_tier text NOT NULL DEFAULT 'Bronze' CHECK (trust_tier IN ('Bronze','Silver','Gold')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Saved farmer fields store GeoJSON polygons and area strictly in acres.
CREATE TABLE IF NOT EXISTS fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  farmer_id uuid NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  village_id uuid NOT NULL REFERENCES villages(id),
  name text NOT NULL DEFAULT 'Main Field',
  geojson jsonb,
  acres numeric(8,3) NOT NULL,
  original_bigha numeric(8,3),
  crop text NOT NULL DEFAULT 'soybean',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Machines track fleet type, pricing, live status, and engine hours for maintenance alerts.
CREATE TABLE IF NOT EXISTS machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('tractor_rotavator','seed_drill','combine_harvester','straw_reaper')),
  rate numeric(10,2) NOT NULL,
  rate_unit text NOT NULL CHECK (rate_unit IN ('hour','acre')),
  engine_hours numeric(10,2) NOT NULL DEFAULT 0,
  service_due_hours numeric(10,2) NOT NULL DEFAULT 250,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','busy','maintenance','broken')),
  village_id uuid REFERENCES villages(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Operators store skills, leave dates, and per-operator secp256k1 keys (private key AES-256-GCM encrypted).
CREATE TABLE IF NOT EXISTS operators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  user_id uuid REFERENCES users(id),
  name text NOT NULL,
  phone text NOT NULL UNIQUE,
  skills text[] NOT NULL DEFAULT '{}',
  unavailable_dates text[] NOT NULL DEFAULT '{}',
  village_id uuid REFERENCES villages(id),
  public_key text NOT NULL,
  enc_private_key text NOT NULL,
  hourly_rate numeric(8,2) NOT NULL DEFAULT 150,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Bookings represent farmer demand from web, missed-call, voice note, or auto straw-reaper offer.
CREATE TABLE IF NOT EXISTS bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  farmer_id uuid NOT NULL REFERENCES farmers(id),
  field_id uuid REFERENCES fields(id),
  village_id uuid NOT NULL REFERENCES villages(id),
  group_id uuid REFERENCES groups(id),
  machine_type text NOT NULL CHECK (machine_type IN ('tractor_rotavator','seed_drill','combine_harvester','straw_reaper')),
  acres numeric(8,3) NOT NULL DEFAULT 2,
  crop text NOT NULL DEFAULT 'soybean',
  needed_date date NOT NULL,
  estimated_hours numeric(6,2) NOT NULL DEFAULT 2,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('draft','pending','assigned','in_progress','completed','cancelled','rain_hold')),
  priority integer NOT NULL DEFAULT 100,
  rain_hold boolean NOT NULL DEFAULT false,
  channel text NOT NULL DEFAULT 'web' CHECK (channel IN ('web','missed_call','voice','whatsapp','auto_offer')),
  transcript text,
  agreed_rate numeric(10,2),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Assignments enforce zero double-booking atomically in Postgres using GiST range exclusions.
CREATE TABLE IF NOT EXISTS assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  booking_id uuid NOT NULL REFERENCES bookings(id),
  machine_id uuid NOT NULL REFERENCES machines(id),
  operator_id uuid NOT NULL REFERENCES operators(id),
  slot tstzrange NOT NULL,
  travel_minutes integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','active','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ex_machine_no_overlap EXCLUDE USING gist (machine_id WITH =, slot WITH &&) WHERE (status <> 'cancelled'),
  CONSTRAINT ex_operator_no_overlap EXCLUDE USING gist (operator_id WITH =, slot WITH &&) WHERE (status <> 'cancelled')
);

-- Jobs hold execution evidence, hashes, operator signature, anomaly flag, and optional on-chain tx_hash.
CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  client_uuid uuid UNIQUE,
  booking_id uuid NOT NULL REFERENCES bookings(id),
  assignment_id uuid REFERENCES assignments(id),
  machine_id uuid NOT NULL REFERENCES machines(id),
  operator_id uuid NOT NULL REFERENCES operators(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','started','closed','verified','flagged')),
  start_meter numeric(10,2),
  end_meter numeric(10,2),
  started_at timestamptz,
  closed_at timestamptz,
  area_geojson jsonb,
  acres_done numeric(8,3),
  diesel_litres numeric(8,2),
  photo_sha256 text,
  photo_path text,
  farmer_confirmed boolean NOT NULL DEFAULT false,
  farmer_otp_hmac text,
  operator_sig text,
  record_hash text,
  prev_hash text,
  tx_hash text,
  flagged boolean NOT NULL DEFAULT false,
  flag_reason text,
  compliance_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Diesel fills track fuel spend per machine and job for accurate machine P&L.
CREATE TABLE IF NOT EXISTS diesel_fills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  machine_id uuid NOT NULL REFERENCES machines(id),
  job_id uuid REFERENCES jobs(id),
  litres numeric(8,2) NOT NULL,
  cost numeric(10,2) NOT NULL,
  filled_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Tools track small rental equipment (Rs300/day + Rs1000 refundable deposit).
CREATE TABLE IF NOT EXISTS tools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  daily_rate numeric(10,2) NOT NULL DEFAULT 300,
  deposit numeric(10,2) NOT NULL DEFAULT 1000,
  late_fee_per_day numeric(10,2) NOT NULL DEFAULT 300,
  condition text NOT NULL DEFAULT 'ok',
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','loaned','damaged','maintenance')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Tool loans track checkout/return dates, condition photos, late fees, and deposit deductions.
CREATE TABLE IF NOT EXISTS tool_loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  tool_id uuid NOT NULL REFERENCES tools(id),
  farmer_id uuid NOT NULL REFERENCES farmers(id),
  out_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL,
  returned_at timestamptz,
  condition_out text NOT NULL DEFAULT 'ok',
  condition_in text,
  photo_out_sha256 text,
  photo_in_sha256 text,
  late_fee numeric(10,2) NOT NULL DEFAULT 0,
  damage_charge numeric(10,2) NOT NULL DEFAULT 0,
  deposit_refund numeric(10,2) NOT NULL DEFAULT 1000,
  status text NOT NULL DEFAULT 'out' CHECK (status IN ('out','returned')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Parts store spare inventory levels and reorder thresholds for mechanic alerts.
CREATE TABLE IF NOT EXISTS parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  stock integer NOT NULL DEFAULT 0,
  reorder_level integer NOT NULL DEFAULT 5,
  unit_cost numeric(10,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Service logs record maintenance events and costs per machine.
CREATE TABLE IF NOT EXISTS service_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  machine_id uuid NOT NULL REFERENCES machines(id),
  description text NOT NULL,
  cost numeric(10,2) NOT NULL DEFAULT 0,
  engine_hours_at_service numeric(10,2) NOT NULL DEFAULT 0,
  serviced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Invoices bill verified jobs or tool penalties with ZERO GST on machine hire.
CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  invoice_no text NOT NULL UNIQUE,
  job_id uuid UNIQUE REFERENCES jobs(id),
  loan_id uuid REFERENCES tool_loans(id),
  farmer_id uuid NOT NULL REFERENCES farmers(id),
  village_id uuid REFERENCES villages(id),
  subtotal numeric(10,2) NOT NULL,
  gst_rate numeric(5,2) NOT NULL DEFAULT 0,
  gst_amount numeric(10,2) NOT NULL DEFAULT 0,
  total numeric(10,2) NOT NULL,
  status text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','partial','paid','deferred')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Invoice items list exact hours or acres billed per invoice.
CREATE TABLE IF NOT EXISTS invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description text NOT NULL,
  qty numeric(10,2) NOT NULL,
  unit text NOT NULL,
  unit_price numeric(10,2) NOT NULL,
  amount numeric(10,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Payments record cash, UPI, or deferred settlement against invoices.
CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  mode text NOT NULL CHECK (mode IN ('cash','upi','deferred')),
  amount numeric(10,2) NOT NULL,
  reference text,
  paid_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Loans track financed machinery purchases for EMI outflow reporting.
CREATE TABLE IF NOT EXISTS loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  machine_id uuid REFERENCES machines(id),
  lender text NOT NULL,
  principal numeric(12,2) NOT NULL,
  interest_rate numeric(5,2) NOT NULL,
  start_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- EMI schedule tracks upcoming and paid monthly loan installments.
CREATE TABLE IF NOT EXISTS emi_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  loan_id uuid NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  due_date date NOT NULL,
  amount numeric(10,2) NOT NULL,
  paid boolean NOT NULL DEFAULT false,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Subsidies track government schemes such as the 40% SMAM combine harvester claim.
CREATE TABLE IF NOT EXISTS subsidies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  machine_id uuid REFERENCES machines(id),
  scheme text NOT NULL,
  expected_amount numeric(12,2) NOT NULL,
  received_amount numeric(12,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('applied','claimed','approved','received')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Notifications store simulated Hindi WhatsApp/SMS/IVR messages displayed in the UI chat log.
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  farmer_id uuid REFERENCES farmers(id),
  phone text,
  channel text NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp','sms','ivr','system')),
  message text NOT NULL,
  status text NOT NULL DEFAULT 'sent',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Events implement a Postgres-backed outbox/bus so background workers run without Redis.
CREATE TABLE IF NOT EXISTS events (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  topic text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Audit log is an append-only SHA-256 hash chain; dharti_app has INSERT+SELECT only.
CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  actor text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash text NOT NULL,
  hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ML decisions record inputs hash, model output, and version for transparent auditing.
CREATE TABLE IF NOT EXISTS ml_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  job_id uuid REFERENCES jobs(id),
  model text NOT NULL,
  model_version text NOT NULL,
  inputs_hash text NOT NULL,
  output jsonb NOT NULL,
  source text NOT NULL DEFAULT 'ml_service',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Credentials hold signed Farm Credit Passport proofs verifiable by banks with farmer consent.
CREATE TABLE IF NOT EXISTS credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  farmer_id uuid NOT NULL REFERENCES farmers(id),
  tier text NOT NULL CHECK (tier IN ('Bronze','Silver','Gold')),
  payload jsonb NOT NULL,
  payload_hash text NOT NULL,
  signature text NOT NULL,
  tx_hash text,
  revoked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Anchors store daily Merkle roots of job and ML decision hashes anchored on-chain.
CREATE TABLE IF NOT EXISTS anchors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES tenants(id),
  merkle_root text NOT NULL UNIQUE,
  leaf_count integer NOT NULL DEFAULT 0,
  tx_hash text,
  status text NOT NULL DEFAULT 'pending',
  anchored_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
