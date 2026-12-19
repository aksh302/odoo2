import { useEffect, useState } from "react";
import { api } from "../api.js";

// Scene 5: Fleet service alerts, low-stock parts, Mark broken button (Hindi notice), and straw-reaper auto-offers.
export default function FleetTab() {
  const [machines, setMachines] = useState([]);
  const [parts, setParts] = useState([]);
  const [msg, setMsg] = useState(null);

  // Loads fleet machines and spare parts.
  const load = () => Promise.all([api.machines(), api.parts()]).then(([m, p]) => { setMachines(m); setParts(p); });
  useEffect(() => { load(); }, []);

  // Marks a machine broken, re-runs queue, and prints the Hindi farmer notification message.
  const broken = async (id) => {
    const res = await api.markBroken(id);
    setMsg(res.message_hi);
    load();
  };

  return (
    <div>
      {msg && <div className="msg">{msg}</div>}
      <div className="card">
        <h3>5. Fleet — Wheat Harvest &amp; Service Alerts</h3>
        <table>
          <thead><tr><th>Code</th><th>Type</th><th>Hours / Due</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            {machines.map((m) => (
              <tr key={m.id}>
                <td>{m.code}</td>
                <td>{m.type}</td>
                <td>{m.engine_hours} / {m.service_due_hours} {m.service_due && <span className="tag amber">Service due</span>}</td>
                <td><span className={`tag ${m.status === "broken" ? "red" : "green"}`}>{m.status}</span></td>
                <td>{m.status !== "broken" && <button className="btn red" onClick={() => broken(m.id)}>Mark broken</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h3>Spare Parts</h3>
        <table>
          <thead><tr><th>Part</th><th>Stock</th><th>Reorder</th><th>Alert</th></tr></thead>
          <tbody>
            {parts.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td><td>{p.stock}</td><td>{p.reorder_level}</td>
                <td>{p.low_stock ? <span className="tag red">Low stock</span> : <span className="tag green">OK</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
