import { useEffect, useState } from "react";
import { api } from "../api.js";

// Scene 3: Operator job start/close with OTP 123456, anomaly flags, hash chain verification, and dev tamper button.
export default function JobsTab() {
  const [jobs, setJobs] = useState([]);
  const [active, setActive] = useState(null);
  const [endMeter, setEndMeter] = useState("");
  const [acres, setAcres] = useState("");
  const [diesel, setDiesel] = useState("10");
  const [photo, setPhoto] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [otp, setOtp] = useState("123456");
  const [chain, setChain] = useState(null);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  // Loads all jobs from the server.
  const load = () => api.jobs().then(setJobs).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  // Starts an assigned job using the current meter reading.
  const start = async (j) => {
    setErr(null);
    await api.startJob(j.id, j.start_meter ?? 0);
    setMsg(`Started ${j.id} (${j.machine_code}).`);
    load();
  };

  // Closes a job, runs anomaly + hash chain seal, creates invoice, and shows straw-reaper offer if harvester.
  const close = async () => {
    setErr(null);
    try {
      const res = await api.closeJob(active.id, { end_meter: Number(endMeter), acres_done: Number(acres), diesel_litres: Number(diesel), photo_name: photo || "field.jpg", farmer_confirmed: confirmed, otp });
      setMsg(`Closed ${res.job.id}. Bill Rs ${res.invoice.total} (no GST).${res.job.flagged ? " FLAGGED: " + res.job.flag_reason : ""}${res.straw_offer ? " " + res.straw_offer.message : ""}`);
      setActive(null);
      load();
    } catch (e) { setErr(e.message); }
  };

  // Runs full SHA-256 + ECDSA verification across all closed jobs.
  const verify = async () => setChain(await api.verifyChain());

  // Calls the hidden dev tamper route to demonstrate the RED alert state.
  const tamper = async (id) => {
    await api.tamperJob(id);
    setMsg(`Dev tampered job ${id} diesel litres. Click "Verify chain" to see RED!`);
    load();
  };

  return (
    <div>
      {msg && <div className="msg">{msg}</div>}
      {err && <div className="msg err">{err}</div>}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3>3. Jobs — Black Soil &amp; Trust Chain</h3>
          <button className="btn" onClick={verify}>Verify chain</button>
        </div>
        {chain && (
          <div className={`banner ${chain.valid ? "green" : "red"}`}>
            {chain.valid ? `GREEN — ${chain.checked} jobs verified intact` : `RED — TAMPERED at ${chain.broken_id}: ${chain.reason}`}
          </div>
        )}
        <table>
          <thead><tr><th>ID</th><th>Farmer</th><th>Machine</th><th>Acres</th><th>Diesel</th><th>Flag</th><th>Action</th></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td>{j.id}</td>
                <td>{j.farmer_name}</td>
                <td>{j.machine_code}</td>
                <td>{j.acres_done ?? j.planned_acres}</td>
                <td>{j.diesel_litres ?? "-"}</td>
                <td>{j.flagged ? <span className="tag red">{j.flag_reason}</span> : <span className="tag green">{j.status}</span>}</td>
                <td className="row">
                  {j.status === "pending" && <button className="btn" onClick={() => start(j)}>Start</button>}
                  {j.status === "started" && <button className="btn warn" onClick={() => { setActive(j); setEndMeter(String((j.start_meter || 0) + 2.5)); setAcres(String(j.planned_acres || 2)); }}>Close</button>}
                  {j.status === "closed" && <button className="btn gray" title="Demo only" onClick={() => tamper(j.id)}>Tamper (dev)</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {active && (
        <div className="card">
          <h3>Close {active.id} ({active.machine_code}, start meter {active.start_meter})</h3>
          <div className="row">
            <input type="number" step="0.1" value={endMeter} onChange={(e) => setEndMeter(e.target.value)} placeholder="End meter" />
            <input type="number" step="0.1" value={acres} onChange={(e) => setAcres(e.target.value)} placeholder="Acres done" />
            <input type="number" step="0.5" value={diesel} onChange={(e) => setDiesel(e.target.value)} placeholder="Diesel L" />
            <input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0]?.name || "")} />
          </div>
          <div className="row">
            <label><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> Farmer confirmed</label>
            <input value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="OTP 123456" style={{ width: 110 }} />
            <button className="btn" onClick={close}>Close &amp; Sign Job</button>
            <button className="btn gray" onClick={() => setActive(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
