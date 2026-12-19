import { useEffect, useState } from "react";
import { api } from "../api.js";

// Scene 4: Small tool checkout (Rs 1000 deposit), check-in (condition, damage, Rs 300/late day), and live board.
export default function ToolsTab() {
  const [tools, setTools] = useState([]);
  const [farmers, setFarmers] = useState([]);
  const [farmerId, setFarmerId] = useState("");
  const [days, setDays] = useState("1");
  const [condition, setCondition] = useState("ok");
  const [damage, setDamage] = useState("0");
  const [msg, setMsg] = useState(null);

  // Loads tools board and farmer list.
  const load = () => Promise.all([api.tools(), api.farmers()]).then(([t, f]) => { setTools(t.tools); setFarmers(f); if (!farmerId && f[0]) setFarmerId(f[0].id); });
  useEffect(() => { load(); }, []);

  // Checks a tool out to the selected farmer with a Rs 1000 deposit.
  const out = async (id) => { await api.checkoutTool(id, farmerId, Number(days)); setMsg(`Checked out ${id} (Rs 1000 deposit held).`); load(); };
  // Checks a tool back in and shows late fee, damage charge, and deposit refund.
  const back = async (id) => {
    const r = await api.checkinTool(id, { condition_in: condition, damage_charge: Number(damage) });
    setMsg(`Returned: ${r.late_days} late day(s), late fee Rs ${r.late_fee}, damage Rs ${r.damage_charge}, deposit refund Rs ${r.deposit_refund}.`);
    load();
  };

  return (
    <div className="card">
      <h3>4. Tools — Whitefly Sprayers &amp; Loans (Rs 300/day, Rs 1000 deposit)</h3>
      {msg && <div className="msg">{msg}</div>}
      <div className="row">
        <select value={farmerId} onChange={(e) => setFarmerId(e.target.value)}>{farmers.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
        <input type="number" min="1" value={days} onChange={(e) => setDays(e.target.value)} style={{ width: 70 }} /> days
        <select value={condition} onChange={(e) => setCondition(e.target.value)}><option value="ok">ok</option><option value="damaged">damaged</option></select>
        <input type="number" value={damage} onChange={(e) => setDamage(e.target.value)} placeholder="Damage Rs" style={{ width: 100 }} />
      </div>
      <table>
        <thead><tr><th>Tool</th><th>Status</th><th>Held By</th><th>Due</th><th>Late</th><th>Action</th></tr></thead>
        <tbody>
          {tools.map((t) => (
            <tr key={t.id}>
              <td>{t.code} {t.name}</td>
              <td><span className={`tag ${t.status === "available" ? "green" : t.status === "damaged" ? "red" : "amber"}`}>{t.status}</span></td>
              <td>{t.active_loan?.farmer_name || "-"}</td>
              <td>{t.active_loan ? t.active_loan.due_at.slice(0, 10) : "-"}</td>
              <td>{t.active_loan?.late_days ? <span className="tag red">{t.active_loan.late_days}d</span> : "-"}</td>
              <td>{t.status === "available" ? <button className="btn" onClick={() => out(t.id)}>Checkout</button> : t.active_loan ? <button className="btn warn" onClick={() => back(t.id)}>Check-in</button> : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
