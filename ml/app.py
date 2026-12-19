"""FastAPI ML microservice for Dharti OS (anomaly detection, rain demand forecast, photo stub)."""
import os
from pathlib import Path

import joblib
import pandas as pd
from fastapi import FastAPI
from pydantic import BaseModel

from train import ARTIFACTS, train_all

MODEL_VERSION = os.getenv("ML_MODEL_VERSION", "1.0.0")
app = FastAPI(title="Dharti OS ML Service", version=MODEL_VERSION)

if not (ARTIFACTS / "anomaly.joblib").exists() or not (ARTIFACTS / "demand.joblib").exists():
    train_all()

ANOMALY_BUNDLE = joblib.load(ARTIFACTS / "anomaly.joblib")
DEMAND_MODEL = joblib.load(ARTIFACTS / "demand.joblib")


class AnomalyInput(BaseModel):
    hours: float
    acres: float
    diesel_litres: float
    meter_delta: float


class DemandInput(BaseModel):
    rainfall_mm: float
    week: int
    crop: str = "soybean"


# Reports health status for scripts and Node ml-client checks.
@app.get("/health")
def health():
    return {"status": "ok", "model_version": MODEL_VERSION}


# Flags unusual diesel, hours, or meter deltas and explains feature contributions in plain English.
@app.post("/predict/anomaly")
def predict_anomaly(inp: AnomalyInput):
    model = ANOMALY_BUNDLE["model"]
    refs = ANOMALY_BUNDLE["refs"]
    row = pd.DataFrame([inp.model_dump()])
    pred = int(model.predict(row)[0])
    score = float(model.decision_function(row)[0])

    safe_acres = max(inp.acres, 0.1)
    safe_hours = max(inp.hours, 0.1)
    diesel_ratio = inp.diesel_litres / max(safe_acres * refs["diesel_per_acre"], 0.1)
    hours_ratio = inp.hours / max(safe_acres * refs["hours_per_acre"], 0.1)
    meter_ratio = inp.meter_delta / safe_hours

    reasons = []
    if diesel_ratio >= 1.9:
        reasons.append(f"diesel {diesel_ratio:.1f}x expected for this acreage")
    if meter_ratio >= 1.7:
        reasons.append(f"meter delta {meter_ratio:.1f}x clock hours")
    if hours_ratio >= 2.2:
        reasons.append(f"hours {hours_ratio:.1f}x expected for this acreage")

    flagged = (pred == -1) or bool(reasons)
    return {
        "flagged": flagged,
        "anomaly_score": round(score, 4),
        "reason": "; ".join(reasons) if reasons else ("statistical outlier detected" if pred == -1 else "within normal operating bounds"),
        "contributions": {
            "diesel_ratio": round(diesel_ratio, 2),
            "hours_ratio": round(hours_ratio, 2),
            "meter_ratio": round(meter_ratio, 2),
        },
        "model_version": MODEL_VERSION,
    }


# Forecasts expected bookings after rainfall for a given week and crop.
@app.post("/predict/demand")
def predict_demand(inp: DemandInput):
    row = pd.DataFrame([inp.model_dump()])
    predicted = float(DEMAND_MODEL.predict(row)[0])
    return {
        "predicted_bookings": round(max(1.0, predicted), 1),
        "recommendation": "hold_harvest_promote_sowing" if inp.rainfall_mm >= 15 else "normal_schedule",
        "model_version": MODEL_VERSION,
    }


# Stub endpoint for future CLIP zero-shot field photo verification.
@app.post("/predict/photo")
def predict_photo():
    # TODO: Integrate CLIP image-text matching to confirm field photo shows expected work.
    return {"verified": True, "confidence": 0.0, "status": "stub_todo", "model_version": MODEL_VERSION}
