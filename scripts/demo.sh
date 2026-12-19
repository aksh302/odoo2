#!/usr/bin/env bash
set -euo pipefail

API_URL="${API_URL:-http://127.0.0.1:8000}"
PG_CONTAINER="${PG_CONTAINER:-dharti-postgres}"

echo "=== 1. Seed database ==="
(cd api && python -m app.seed)

echo "=== 2. Fetch first farmer ID ==="
FARMER_ID=$(curl -sf "$API_URL/farmers" | python -c "import sys,json; print(json.load(sys.stdin)[0]['id'])")
FIELD_ID=$(curl -sf "$API_URL/farmers" | python -c "import sys,json; print(json.load(sys.stdin)[0]['fields'][0]['id'])")

echo "=== 3. Fire 20 bookings ==="
for i in $(seq 1 20); do
  curl -sf -X POST "$API_URL/bookings" \
    -H "Content-Type: application/json" \
    -d "{\"farmer_id\":\"$FARMER_ID\",\"field_id\":\"$FIELD_ID\",\"machine_type\":\"tractor_rotavator\",\"requested_date\":\"2026-12-20\",\"estimated_hours\":2.0}" > /dev/null
done

echo "=== 4. Run fair-queue scheduler ==="
curl -sf -X POST "$API_URL/schedule/run" | python -m json.tool | head -n 25

echo "=== 5. Trigger rain event (30mm heavy rain) ==="
curl -sf -X POST "$API_URL/rain-event" \
  -H "Content-Type: application/json" \
  -d '{"rainfall_mm":30.0,"shift_days":1,"week":28,"crop":"soybean"}' | python -m json.tool | head -n 30

echo "=== 6. Start and close a job (polygon + high diesel to trigger ML flag + OTP 123456) ==="
JOB_ID=$(curl -sf "$API_URL/jobs" | python -c "import sys,json; print([j for j in json.load(sys.stdin) if j['status']=='assigned'][0]['id'])")
curl -sf -X POST "$API_URL/jobs/$JOB_ID/start" -H "Content-Type: application/json" -d '{"start_meter":100.0}' | python -m json.tool
curl -sf -X POST "$API_URL/jobs/$JOB_ID/close" \
  -H "Content-Type: application/json" \
  -d '{"end_meter":102.5,"diesel_litres":35.0,"farmer_otp":"123456","polygon":{"type":"Polygon","coordinates":[[[75.857,22.719],[75.858,22.719],[75.858,22.720],[75.857,22.720],[75.857,22.719]]]}}' | python -m json.tool

echo "=== 7. Verify audit chain (GREEN) ==="
curl -sf "$API_URL/verify/audit" | python -m json.tool

echo "=== 8. Verify closed job hash ==="
curl -sf "$API_URL/verify/job/$JOB_ID" | python -m json.tool

echo "=== 9. Tamper audit_log as Postgres superuser ==="
docker exec "$PG_CONTAINER" psql -U postgres -d dharti -c "UPDATE audit_log SET actor = 'TAMPERED_DEMO' WHERE id = (SELECT max(id) FROM audit_log);"

echo "=== 10. Verify audit chain again (RED!) ==="
curl -sf "$API_URL/verify/audit" | python -m json.tool
