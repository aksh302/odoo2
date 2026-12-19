import { useEffect, useState } from "react";
import { api } from "../api.js";

// Scene 2: Displays the oldest-first fair queue, greedy Assign button, and 100mm rain release button.
export default function QueueTab() {
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState(null);

  // Refreshes the fair queue from the server.
  const load = () => api.queue().then((d) => setRows(d.queue));
  useEffect(() => { load(); }, []);

  // Triggers greedy non-overlapping assignment for pending bookings.
  const runAssign = async () => {
    const res = await api.assignQueue();
    setMsg(`Assigned ${res.assigned.length} bookings (${res.unassigned.length} waiting).`);
    load();
  };

  // Releases rain-held bookings after 100mm rain and re-runs assignment.
  const runRain = async () => {
    const res = await api.rain100mm();
    setMsg(`100 mm rain released ${res.released} held bookings; assigned ${res.assigned.length}.`);
    load();
  };

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>2. Queue — Fair Order (Oldest First, After 100 mm Rain)</h3>
        <div className="row">
          <button className="btn" onClick={runAssign}>Assign</button>
          <button className="btn warn" onClick={runRain}>100 mm rain</button>
        </div>
      </div>
      {msg && <div className="msg">{msg}</div>}
      <table>
        <thead><tr><th>#</th><th>Farmer</th><th>Village</th><th>Machine</th><th>Acres</th><th>Rate</th><th>Date</th><th>Status</th><th>Slot</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.position}</td>
              <td>{r.farmer_name}{r.group_name ? ` (${r.group_name})` : ""}</td>
              <td>{r.village_name}</td>
              <td>{r.machine_type}</td>
              <td>{r.acres}</td>
              <td>Rs {r.effective_rate}{r.group_name ? " *" : ""}</td>
              <td>{r.needed_date}</td>
              <td><span className={`tag ${r.status === "assigned" ? "green" : r.status === "rain_hold" ? "amber" : ""}`}>{r.status}</span></td>
              <td>{r.assignment ? `${r.assignment.travel_minutes}m travel` : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small>* 10% group discount applied.</small>
    </div>
  );
}
