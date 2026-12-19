"""Train seeded IsolationForest (job anomaly) and GradientBoostingRegressor (rain demand) models."""
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import GradientBoostingRegressor, IsolationForest
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

ARTIFACTS = Path(__file__).resolve().parent / "artifacts"
CROPS = ["soybean", "wheat", "gram", "cotton", "maize", "onion"]


# Builds realistic Indore farm jobs with injected diesel/meter fraud for zero-setup training.
def make_jobs_df(n_normal: int = 450, n_fraud: int = 35, seed: int = 42) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    acres = rng.uniform(1.0, 12.0, n_normal)
    hours = np.clip(acres * rng.normal(0.75, 0.12, n_normal), 0.6, 14.0)
    meter_delta = np.clip(hours + rng.normal(0.0, 0.12, n_normal), 0.5, 15.0)
    diesel = np.clip(acres * rng.normal(3.8, 0.45, n_normal), 2.0, 65.0)
    normal = pd.DataFrame({"hours": hours, "acres": acres, "diesel_litres": diesel, "meter_delta": meter_delta, "is_fraud": 0})

    fa = rng.uniform(1.5, 8.0, n_fraud)
    fh = np.clip(fa * rng.normal(0.75, 0.1, n_fraud), 1.0, 10.0)
    fd = fa * 3.8 * rng.uniform(2.6, 4.2, n_fraud)
    fm = fh.copy()
    for i in range(n_fraud):
        if i % 3 == 1:
            fm[i] = fh[i] * rng.uniform(2.2, 3.2)
            fd[i] = fa[i] * 3.8
    fraud = pd.DataFrame({"hours": fh, "acres": fa, "diesel_litres": fd, "meter_delta": fm, "is_fraud": 1})
    return pd.concat([normal, fraud], ignore_index=True)


# Generates seasonal Indore rainfall-to-booking samples to train the demand forecast model.
def make_rain_df(n: int = 450, seed: int = 42) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rain = np.clip(rng.exponential(12.0, n), 0.0, 90.0)
    week = rng.integers(1, 53, n)
    crop = rng.choice(CROPS, n)
    boost = {"soybean": 4.0, "wheat": 5.0, "gram": 2.0, "cotton": 3.0, "maize": 1.5, "onion": 1.0}
    bookings = []
    for r, w, c in zip(rain, week, crop):
        base = 18.0 if 24 <= w <= 38 else (15.0 if 42 <= w <= 48 else 7.0)
        eff = 4.0 if 4 <= r <= 18 else (-0.25 * (r - 18) if r > 18 else 0.0)
        bookings.append(max(1.0, round(base + boost[c] + eff + rng.normal(0, 1.8), 1)))
    return pd.DataFrame({"rainfall_mm": rain, "week": week, "crop": crop, "bookings": bookings})


# Fits both models and persists them with joblib under ml/artifacts/.
def train_all() -> None:
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    jdf = make_jobs_df()
    iso = IsolationForest(n_estimators=200, contamination=0.075, random_state=42)
    iso.fit(jdf[["hours", "acres", "diesel_litres", "meter_delta"]])
    normal = jdf[jdf["is_fraud"] == 0]
    refs = {
        "diesel_per_acre": float((normal["diesel_litres"] / np.maximum(normal["acres"], 0.1)).median()),
        "hours_per_acre": float((normal["hours"] / np.maximum(normal["acres"], 0.1)).median()),
    }
    joblib.dump({"model": iso, "refs": refs}, ARTIFACTS / "anomaly.joblib")

    rdf = make_rain_df()
    pre = ColumnTransformer([("crop", OneHotEncoder(handle_unknown="ignore"), ["crop"]), ("num", "passthrough", ["rainfall_mm", "week"])])
    gbr = Pipeline([("pre", pre), ("gbr", GradientBoostingRegressor(n_estimators=150, max_depth=3, random_state=42))])
    gbr.fit(rdf[["rainfall_mm", "week", "crop"]], rdf["bookings"])
    joblib.dump(gbr, ARTIFACTS / "demand.joblib")
    print("Trained and saved anomaly.joblib and demand.joblib")


if __name__ == "__main__":
    train_all()
