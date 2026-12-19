import { useEffect, useState } from "react";
import { api } from "../api.js";

// Scene 1: Handles single bookings (bigha/acres), returning-farmer autofill, group bookings, and missed-call intake.
export default function IntakeTab() {
  const [farmers, setFarmers] = useState([]);
  const [villages, setVillages] = useState([]);
  const [farmerId, setFarmerId] = useState("");
  const [villageId, setVillageId] = useState("");
  const [unit, setUnit] = useState("bigha");
  const [area, setArea] = useState("4");
  const [acresPreview, setAcresPreview] = useState("2.48");
  const [crop, setCrop] = useState("soybean");
  const [machine, setMachine] = useState("tractor_rotavator");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [groupMode, setGroupMode] = useState(false);
  const [groupIds, setGroupIds] = useState([]);
  const [groupName, setGroupName] = useState("Sanwer Sangh");
  const [phone, setPhone] = useState("9826554433");
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    Promise.all([api.farmers(), api.villages()]).then(([f, v]) => {
      setFarmers(f); setVillages(v);
      if (f[0]) { setFarmerId(f[0].id); setVillageId(f[0].village_id); setArea(String(f[0].saved_acres)); setUnit("acres"); setCrop(f[0].default_crop); }
    }).catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    if (unit === "acres") return setAcresPreview(area || "0");
    const dist = villages.find((v) => v.id === villageId)?.district || "Indore";
    api.convert(area || 0, dist).then((r) => setAcresPreview(String(r.acres))).catch(() => {});
  }, [area, unit, villageId, villages]);

  // Autofills saved field acres, village, and crop when a returning farmer is selected.
  const pickFarmer = (id) => {
    setFarmerId(id);
    const f = farmers.find((x) => x.id === id);
    if (f) { setVillageId(f.village_id); setUnit("acres"); setArea(String(f.saved_acres)); setCrop(f.default_crop); }
  };

  // Submits either a single booking or a multi-farmer group booking and displays Hindi confirmation.
  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    try {
      const payload = groupMode
        ? { farmer_ids: groupIds, group_name: groupName, machine_type: machine, crop, needed_date: date, [unit]: Number(area) }
        : { farmer_id: farmerId, village_id: villageId, machine_type: machine, crop, needed_date: date, [unit]: Number(area) };
      const res = await api.createBooking(payload);
      setMsg(res.confirmation_hi);
    } catch (e2) { setErr(e2.message); }
  };

  // Simulates an incoming missed call turning into a draft booking.
  const simulateMissedCall = async () => {
    setErr(null);
    try {
      const res = await api.missedCall(phone, machine);
      setMsg(`Draft created (${res.id}): ${res.confirmation_hi}`);
    } catch (e2) { setErr(e2.message); }
  };

  return (
    <div>
      {msg && <div className="msg">{msg}</div>}
      {err && <div className="msg err">{err}</div>}
      <form className="card" onSubmit={submit}>
        <h3>1. Intake — Calls Before Monsoon (No GST)</h3>
        <div className="row">
          <label><input type="checkbox" checked={groupMode} onChange={(e) => setGroupMode(e.target.checked)} /> Group booking</label>
          {groupMode && <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Group name" />}
        </div>
        {!groupMode ? (
          <div className="row">
            <select value={farmerId} onChange={(e) => pickFarmer(e.target.value)}>
              {farmers.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.saved_acres} ac)</option>)}
            </select>
            <select value={villageId} onChange={(e) => setVillageId(e.target.value)}>
              {villages.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
        ) : (
          <div className="row">
            {farmers.slice(0, 8).map((f) => (
              <label key={f.id} style={{ fontSize: 13 }}>
                <input type="checkbox" checked={groupIds.includes(f.id)} onChange={(e) => setGroupIds((p) => e.target.checked ? [...p, f.id] : p.filter((x) => x !== f.id))} /> {f.name}
              </label>
            ))}
          </div>
        )}
        <div className="row">
          <input type="number" step="0.1" value={area} onChange={(e) => setArea(e.target.value)} style={{ width: 90 }} />
          <select value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="bigha">Bigha</option>
            <option value="acres">Acres</option>
          </select>
          <span style={{ fontSize: 13 }}>Stored: <strong>{acresPreview} acres</strong></span>
          <input value={crop} onChange={(e) => setCrop(e.target.value)} placeholder="Crop" style={{ width: 110 }} />
          <select value={machine} onChange={(e) => setMachine(e.target.value)}>
            <option value="tractor_rotavator">Tractor+Rotavator (Rs1000/hr)</option>
            <option value="seed_drill">Seed Drill (Rs900/ac)</option>
            <option value="combine_harvester">Combine Harvester (Rs2000/ac)</option>
            <option value="straw_reaper">Straw Reaper (Rs1200/ac)</option>
          </select>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="btn" type="submit">Create Booking</button>
        </div>
      </form>
      <div className="card">
        <h3>Simulate Missed Call</h3>
        <div className="row">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone number" />
          <button className="btn warn" onClick={simulateMissedCall}>Simulate missed call</button>
        </div>
      </div>
    </div>
  );
}
