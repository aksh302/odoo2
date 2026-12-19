import { useEffect, useState } from "react";
import { api } from "../api.js";

// Scene 6: Owner summary with machine income, idle machines, village dues, operator pay, payments, EMIs/subsidy, and bills.
export default function OwnerTab() {
  const [data, setData] = useState(null);
  const [invId, setInvId] = useState("");
  const [mode, setMode] = useState("cash");
  const [amount, setAmount] = useState("");
  const [msg, setMsg] = useState(null);

  // Loads aggregated owner financials.
  const load = () => api.ownerSummary().then((d) => { setData(d); if (d.unpaidInvoices[0] && !invId) { setInvId(d.unpaidInvoices[0].id); setAmount(String(d.unpaidInvoices[0].total)); } });
  useEffect(() => { load(); }, []);

  // Records a cash, UPI, or deferred payment against an unpaid invoice.
  const pay = async () => {
    if (!invId) return;
    await api.addPayment({ invoice_id: invId, mode, amount: Number(amount) });
    setMsg(`Recorded ${mode} payment of Rs ${amount}.`);
    load();
  };

  if (!data) return <div className="card">Loading owner summary...</div>;
  return (
    <div>
      {msg && <div className="msg">{msg}</div>}
      <div className="card">
        <h3>6. Owner — After Harvest (No GST on Machine Hire)</h3>
        <strong>Idle machines (0 jobs):</strong> {data.idleMachines.map((m) => m.code).join(", ") || "None"}
      </div>
      <div className="card">
        <h3>Income per Machine</h3>
        <table><thead><tr><th>Code</th><th>Type</th><th>Jobs</th><th>Income</th></tr></thead>
          <tbody>{data.incomeByMachine.map((m) => <tr key={m.id}><td>{m.code}</td><td>{m.type}</td><td>{m.jobs_count}</td><td>Rs {m.income}</td></tr>)}</tbody>
        </table>
      </div>
      <div className="card">
        <h3>Dues by Village &amp; Record Payment</h3>
        <div className="row">
          <select value={invId} onChange={(e) => setInvId(e.target.value)}>
            {data.unpaidInvoices.map((i) => <option key={i.id} value={i.id}>{i.id} — Rs {i.total}</option>)}
          </select>
          <select value={mode} onChange={(e) => setMode(e.target.value)}><option value="cash">cash</option><option value="upi">upi</option><option value="deferred">deferred</option></select>
          <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ width: 100 }} />
          <button className="btn" onClick={pay}>Record Payment</button>
        </div>
        <table><thead><tr><th>Village</th><th>Due</th></tr></thead>
          <tbody>{data.duesByVillage.map((d) => <tr key={d.village}><td>{d.village}</td><td>Rs {d.due}</td></tr>)}</tbody>
        </table>
      </div>
      <div className="card">
        <h3>Operator Pay (hours x Rs 150) &amp; Finance (EMIs / 40% Subsidy)</h3>
        <table><thead><tr><th>Operator</th><th>Hours</th><th>Pay</th></tr></thead>
          <tbody>{data.operatorPay.map((o) => <tr key={o.id}><td>{o.name}</td><td>{o.hours}</td><td>Rs {o.pay}</td></tr>)}</tbody>
        </table>
        <table style={{ marginTop: 10 }}><thead><tr><th>Kind</th><th>Label</th><th>Amount</th><th>Status</th></tr></thead>
          <tbody>{data.financeItems.map((fi) => <tr key={fi.id}><td><span className="tag">{fi.kind}</span></td><td>{fi.label}</td><td>Rs {fi.amount}</td><td>{fi.status}</td></tr>)}</tbody>
        </table>
      </div>
      <div className="card">
        <h3>Bills per Farmer (No GST)</h3>
        {data.farmerBills.map((fb) => (
          <div key={fb.farmer_id} style={{ marginBottom: 8 }}>
            <strong>{fb.farmer_name} — Total Rs {fb.total}</strong>
            {fb.bills.map((b) => <div key={b.invoice_id} style={{ fontSize: 13 }}>{b.invoice_id}: {b.items[0]?.label} | {b.acres} ac | {b.hours} hr | Rs {b.total} ({b.paid ? "PAID" : "UNPAID"})</div>)}
          </div>
        ))}
      </div>
    </div>
  );
}
