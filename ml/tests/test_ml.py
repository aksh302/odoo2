"""pytest checks verifying that injected diesel fraud is flagged by /predict/anomaly."""
from fastapi.testclient import TestClient

from app import app

client = TestClient(app)


# Confirms high diesel consumption relative to acreage is flagged with a readable reason.
def test_injected_diesel_fraud_flagged():
    res = client.post(
        "/predict/anomaly",
        json={"hours": 2.0, "acres": 2.5, "diesel_litres": 32.0, "meter_delta": 2.0},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["flagged"] is True
    assert "diesel" in body["reason"].lower()


# Confirms normal Indore tractor usage passes without being flagged.
def test_normal_job_not_flagged():
    res = client.post(
        "/predict/anomaly",
        json={"hours": 3.0, "acres": 4.0, "diesel_litres": 15.0, "meter_delta": 3.0},
    )
    assert res.status_code == 200
    assert res.json()["flagged"] is False
