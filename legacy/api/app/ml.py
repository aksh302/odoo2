"""Self-contained ML module: synthetic training data, IsolationForest anomaly check, and rain demand forecast."""
from functools import lru_cache
from typing import Any

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import GradientBoostingRegressor, IsolationForest
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder
from sqlalchemy.orm import Session

from app.trust import append_audit_entry, canonical_json, sha256_hex

CROPS = ["soybean", "wheat", "gram", "cotton", "maize", "onion"]


def _make_synthetic_jobs(n_normal: int = 400, n_fraud: int = 30, seed: int = 42) -> pd.DataFrame:
    """Generate realistic Indore farm jobs with injected diesel/meter fraud so the detector trains zero-setup."""
    rng = np.random.default_rng(seed)
    acres = rng.uniform(1.0, 12.0, size=n_normal)
    hours = np.clip(acres * rng.normal(0.75, 0.12, size=n_normal), 0.6, 14.0)
    meter_delta = np.clip(hours + rng.normal(0.0, 0.12, size=n_normal), 0.5, 15.0)
    diesel_litres = np.clip(acres * rng.normal(3.8, 0.45, size=n_normal), 2.0, 65.0)
    normal_df = pd.DataFrame(
        {"hours": hours, "acres": acres, "diesel_litres": diesel_litres, "meter_delta": meter_delta, "is_fraud": 0}
    )

    f_acres = rng.uniform(1.5, 8.0, size=n_fraud)
    f_hours = np.clip(f_acres * rng.normal(0.75, 0.1, size=n_fraud), 1.0, 10.0)
    f_diesel = f_acres * 3.8 * rng.uniform(2.6, 4.2, size=n_fraud)
    f_meter = f_hours.copy()
    for i in range(n_fraud):
        if i % 3 == 1:
            f_meter[i] = f_hours[i] * rng.uniform(2.1, 3.2)
            f_diesel[i] = f_acres[i] * 3.8 * rng.uniform(0.9, 1.3)
        elif i % 3 == 2:
            f_acres[i] = max(0.5, f_acres[i] * 0.35)
    fraud_df = pd.DataFrame(
        {"hours": f_hours, "acres": f_acres, "diesel_litres": f_diesel, "meter_delta": f_meter, "is_fraud": 1}
    )
    return pd.concat([normal_df, fraud_df], ignore_index=True)


def _make_synthetic_rain(n_samples: int = 450, seed: int = 42) -> pd.DataFrame:
    """Create seasonal Indore rainfall-vs-booking samples to train the rain demand regressor."""
    rng = np.random.default_rng(seed)
    rainfall_mm = np.clip(rng.exponential(scale=12.0, size=n_samples), 0.0, 90.0)
    week = rng.integers(1, 53, size=n_samples)
    crop = rng.choice(CROPS, size=n_samples)
    crop_boost = {"soybean": 4.0, "wheat": 5.0, "gram": 2.0, "cotton": 3.0, "maize": 1.5, "onion": 1.0}
    bookings = []
    for r, w, c in zip(rainfall_mm, week, crop):
        seasonal = 16.0 if 24 <= w <= 38 else (14.0 if 42 <= w <= 48 else 6.0)
        rain_effect = 4.0 if 4.0 <= r <= 18.0 else (-0.28 * (r - 18.0) if r > 18.0 else 0.0)
        bookings.append(max(1.0, round(seasonal + crop_boost[c] + rain_effect + rng.normal(0.0, 1.8), 1)))
    return pd.DataFrame({"rainfall_mm": rainfall_mm, "week": week, "crop": crop, "bookings": bookings})


@lru_cache
def _anomaly_model() -> tuple[IsolationForest, dict[str, float]]:
    """Train and cache IsolationForest once per process so job closes stay fast."""
    df = _make_synthetic_jobs()
    model = IsolationForest(n_estimators=150, contamination=0.075, random_state=42)
    model.fit(df[["hours", "acres", "diesel_litres", "meter_delta"]])
    normal = df[df["is_fraud"] == 0]
    refs = {
        "diesel_per_acre": float((normal["diesel_litres"] / np.maximum(normal["acres"], 0.1)).median()),
        "hours_per_acre": float((normal["hours"] / np.maximum(normal["acres"], 0.1)).median()),
    }
    return model, refs


@lru_cache
def _rain_model() -> Pipeline:
    """Train and cache the GradientBoosting rain-to-demand model once per process."""
    df = _make_synthetic_rain()
    pre = ColumnTransformer(
        transformers=[
            ("crop_ohe", OneHotEncoder(handle_unknown="ignore"), ["crop"]),
            ("num", "passthrough", ["rainfall_mm", "week"]),
        ]
    )
    pipe = Pipeline([("pre", pre), ("gbr", GradientBoostingRegressor(n_estimators=120, max_depth=3, random_state=42))])
    pipe.fit(df[["rainfall_mm", "week", "crop"]], df["bookings"])
    return pipe


def _explain_anomaly(hours: float, acres: float, diesel_litres: float, meter_delta: float, refs: dict[str, float]) -> list[str]:
    """Turn raw model inputs into plain-English reasons an owner can act on immediately."""
    reasons: list[str] = []
    expected_diesel = max(acres, 0.1) * refs["diesel_per_acre"]
    diesel_ratio = diesel_litres / max(expected_diesel, 0.1)
    if diesel_ratio >= 1.8:
        reasons.append(f"diesel {diesel_ratio:.1f}x expected for this acreage")

    meter_ratio = meter_delta / max(hours, 0.1)
    if meter_ratio >= 1.6:
        reasons.append(f"meter delta {meter_ratio:.1f}x clock hours ({meter_delta:.1f}h vs {hours:.1f}h)")
    elif meter_ratio <= 0.4 and hours >= 1.5:
        reasons.append(f"meter delta suspiciously low ({meter_delta:.1f}h for {hours:.1f}h job)")

    hours_ratio = hours / max(max(acres, 0.1) * refs["hours_per_acre"], 0.1)
    if hours_ratio >= 2.2:
        reasons.append(f"job duration {hours_ratio:.1f}x expected for {acres:.1f} acres")
    return reasons


def check_job_anomaly(db: Session, *, hours: float, acres: float, diesel_litres: float, meter_delta: float) -> dict[str, Any]:
    """Flag unusual diesel, hours, or meter jumps and record the decision in the hash-chained audit_log."""
    model, refs = _anomaly_model()
    inputs = {"hours": round(hours, 3), "acres": round(acres, 3), "diesel_litres": round(diesel_litres, 3), "meter_delta": round(meter_delta, 3)}
    row = pd.DataFrame([inputs])
    pred = int(model.predict(row)[0])
    score = float(model.decision_function(row)[0])
    reasons = _explain_anomaly(hours, acres, diesel_litres, meter_delta, refs)
    flagged = (pred == -1) or bool(reasons)

    result = {
        "flagged": flagged,
        "anomaly_score": round(score, 4),
        "reason": "; ".join(reasons) if reasons else ("statistical outlier detected" if pred == -1 else "within normal operating bounds"),
        "inputs_hash": sha256_hex(canonical_json(inputs)),
    }
    append_audit_entry(
        db,
        actor="ml_isolation_forest",
        action="ml_anomaly_check",
        entity_type="ml",
        entity_id=result["inputs_hash"][:16],
        payload=result,
    )
    return result


def forecast_rain_demand(db: Session, *, rainfall_mm: float, week: int, crop: str = "soybean") -> dict[str, Any]:
    """Predict expected booking volume after rainfall and log the forecast in audit_log."""
    pipe = _rain_model()
    inputs = {"rainfall_mm": float(rainfall_mm), "week": int(week), "crop": str(crop)}
    pred = float(pipe.predict(pd.DataFrame([inputs]))[0])
    result = {
        "predicted_bookings": round(max(0.0, pred), 1),
        "recommendation": "hold_harvest_promote_sowing" if rainfall_mm >= 15.0 else "normal_schedule",
        "inputs_hash": sha256_hex(canonical_json(inputs)),
    }
    append_audit_entry(
        db,
        actor="ml_rain_gbr",
        action="ml_rain_forecast",
        entity_type="ml",
        entity_id=result["inputs_hash"][:16],
        payload=result,
    )
    return result
