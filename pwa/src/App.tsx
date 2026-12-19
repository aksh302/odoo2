import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { FieldPolygonMap } from "./components/FieldPolygonMap";

type Tab = "operator" | "queue" | "fleet_tools" | "dashboard_verify";

export default function App() {
  const [tab, setTab] = useState<Tab>("operator");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [jobs, setJobs] = useState<any[]>([]);
  const [queue, setQueue] = useState<any[]>([]);
  const [machines, setMachines] = useState<any[]>([]);
  const [farmers, setFarmers] = useState<any[]>([]);
  const [tools, setTools] = useState<any[]>([]);
  const [dashboard, setDashboard] = useState<any | null>(null);
  const [opPay, setOpPay] = useState<any[]>([]);

  // Operator job close form
  const [selectedJob, setSelectedJob] = useState<any | null>(null);
  const [startMeter, setStartMeter] = useState("120.0");
  const [endMeter, setEndMeter] = useState("122.5");
  const [dieselLitres, setDieselLitres] = useState("11.0");
  const [otp, setOtp] = useState("123456");
  const [polyGeojson, setPolyGeojson] = useState<any | null>(null);
  const [polyAcres, setPolyAcres] = useState(0);
  const [photoBase64, setPhotoBase64] = useState<string | null>(null);
  const [closeReceipt, setCloseReceipt] = useState<any | null>(null);

  // Queue / rain / missed-call
  const [rainfallMm, setRainfallMm] = useState("28");
  const [missedPhone, setMissedPhone] = useState("9826112233");

  // Fleet+Tools
  const [checkoutFarmer, setCheckoutFarmer] = useState("");
  const [damageMap, setDamageMap] = useState<Record<string, string>>({});

  // Dashboard+Verify
  const [auditResult, setAuditResult] = useState<any | null>(null);
  const [jobVerifyResult, setJobVerifyResult] = useState<any | null>(null);

  const handlePoly = useCallback((geo: any | null, acres: number) => {
    setPolyGeojson(geo);
    setPolyAcres(acres);
  }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  const loadTab = useCallback(async (active: Tab) => {
    setError(null);
    try {
      if (active === "operator") {
        setJobs(await api.getJobs());
      } else if (active === "queue") {
        setQueue((await api.getQueue()).queue);
      } else if (active === "fleet_tools") {
        const [m, tb, fm] = await Promise.all([api.getMachines(), api.getToolsBoard(), api.getFarmers()]);
        setMachines(m);
        setTools(tb.tools);
        setFarmers(fm);
        if (fm.length && !checkoutFarmer) setCheckoutFarmer(fm[0].id);
      } else if (active === "dashboard_verify") {
        const [d, op, js] = await Promise.all([api.getDashboard(), api.getOperatorPay(), api.getJobs()]);
        setDashboard(d);
        setOpPay(op.operators);
        setJobs(js);
      }
    } catch (err: any) {
      setError(`Could not reach API (${err.message}). Make sure Postgres + FastAPI are running.`);
    }
  }, [checkoutFarmer]);

  useEffect(() => {
    loadTab(tab);
  }, [tab, loadTab]);

  const onPhotoChange = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setPhotoBase64(String(reader.result || ""));
    reader.readAsDataURL(file);
  };

  const handleStartJob = async (job: any) => {
    try {
      await api.startJob(job.id, Number(startMeter) || 0);
      flash(`Started job for ${job.farmer_name} (${job.machine_code}).`);
      await loadTab("operator");
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCloseJob = async () => {
    if (!selectedJob) return;
    try {
      const res = await api.closeJob(selectedJob.id, {
        end_meter: Number(endMeter),
        polygon: polyGeojson,
        area_acres: polyAcres > 0 ? polyAcres : (selectedJob.planned_acres || 2.5),
        diesel_litres: Number(dieselLitres),
        farmer_otp: otp,
        photo_base64: photoBase64,
      });
      setCloseReceipt(res);
      flash(`Job closed & signed! Hash ${res.record_hash.slice(0, 12)}... | Invoice ${res.invoice_no} (Rs ${res.invoice_total}, No GST)`);
      setSelectedJob(null);
      await loadTab("operator");
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Dharti OS</span>
          <small>Indore Agri Rentals</small>
        </div>
        <nav className="nav">
          <button className={tab === "operator" ? "active" : ""} onClick={() => setTab("operator")}>Operator</button>
          <button className={tab === "queue" ? "active" : ""} onClick={() => setTab("queue")}>Queue</button>
          <button className={tab === "fleet_tools" ? "active" : ""} onClick={() => setTab("fleet_tools")}>Fleet+Tools</button>
          <button className={tab === "dashboard_verify" ? "active" : ""} onClick={() => setTab("dashboard_verify")}>Dashboard+Verify</button>
        </nav>
      </header>

      <main className="main">
        {error && <div className="alert error">{error}</div>}
        {notice && <div className="alert success">{notice}</div>}

        {/* 1. OPERATOR */}
        {tab === "operator" && (
          <>
            <div className="card">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2>Operator Jobs</h2>
                <button className="btn secondary sm" onClick={() => loadTab("operator")}>Refresh</button>
              </div>
              {jobs.length === 0 ? (
                <p style={{ color: "#5a6555", fontSize: "0.9rem" }}>
                  No assigned jobs yet. Open <strong>Queue</strong> and click <strong>Run Scheduler</strong>.
                </p>
              ) : (
                jobs.map((j) => (
                  <div key={j.id} className="card" style={{ marginBottom: 10, background: "#fafaf6" }}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <div>
                        <strong>{j.farmer_name}</strong> · {j.village}
                        <div style={{ fontSize: "0.82rem", color: "#5a6555" }}>
                          {j.machine_code} ({j.machine_type}) · Op: {j.operator_name} · Plan: {j.planned_acres ?? "?"} ac
                        </div>
                      </div>
                      <span className={`badge ${j.flagged ? "red" : j.status === "verified" ? "green" : j.status === "started" ? "amber" : "gray"}`}>
                        {j.status}
                      </span>
                    </div>
                    {j.reason && <div className="alert error" style={{ marginTop: 8, marginBottom: 0 }}>ML Flag: {j.reason}</div>}
                    <div className="row" style={{ marginTop: 10 }}>
                      {j.status === "assigned" && (
                        <>
                          <input
                            style={{ width: 95, padding: "7px 8px", borderRadius: 8, border: "1px solid #dfe2d8" }}
                            value={startMeter}
                            onChange={(e) => setStartMeter(e.target.value)}
                            placeholder="Start mtr"
                          />
                          <button className="btn sm" onClick={() => handleStartJob(j)}>Start Job</button>
                        </>
                      )}
                      {j.status === "started" && (
                        <button
                          className="btn amber sm"
                          onClick={() => {
                            setSelectedJob(j);
                            setEndMeter(String(((j.start_meter ?? 120) + 2.5).toFixed(1)));
                          }}
                        >
                          Close Job &amp; OTP Sign
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {selectedJob && (
              <div className="card" style={{ borderColor: "#14532d", borderWidth: 2 }}>
                <h3>Close Job: {selectedJob.farmer_name} ({selectedJob.machine_code})</h3>
                <div className="grid">
                  <div className="field">
                    <label>End Meter (hrs) — started at {selectedJob.start_meter}</label>
                    <input value={endMeter} onChange={(e) => setEndMeter(e.target.value)} type="number" step="0.1" />
                  </div>
                  <div className="field">
                    <label>Diesel Used (litres)</label>
                    <input value={dieselLitres} onChange={(e) => setDieselLitres(e.target.value)} type="number" step="0.5" />
                  </div>
                  <div className="field">
                    <label>Farmer OTP (mock: 123456)</label>
                    <input value={otp} onChange={(e) => setOtp(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>Field Photo (Camera)</label>
                    <input type="file" accept="image/*" capture="environment" onChange={(e) => onPhotoChange(e.target.files?.[0])} />
                  </div>
                </div>
                <FieldPolygonMap onPolygonChange={handlePoly} />
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="btn" onClick={handleCloseJob}>Submit, Hash &amp; Anchor</button>
                  <button className="btn secondary" onClick={() => setSelectedJob(null)}>Cancel</button>
                </div>
              </div>
            )}

            {closeReceipt && (
              <div className="card">
                <h3>Last Closed Job Receipt</h3>
                <div className="mono">Record SHA-256: {closeReceipt.record_hash}</div>
                <div className="mono">Operator secp256k1 Sig: {closeReceipt.operator_sig}</div>
                <div className="mono">On-Chain TX: {closeReceipt.chain?.tx_hash || closeReceipt.chain?.status}</div>
                <div style={{ marginTop: 6, fontSize: "0.88rem" }}>
                  Invoice <strong>{closeReceipt.invoice_no}</strong>: Rs {closeReceipt.invoice_total} (GST: Rs 0)
                  {" · "}ML: <strong>{closeReceipt.anomaly?.flagged ? `FLAGGED (${closeReceipt.anomaly.reason})` : "OK"}</strong>
                </div>
              </div>
            )}
          </>
        )}

        {/* 2. QUEUE */}
        {tab === "queue" && (
          <>
            <div className="card">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2>Fair Queue &amp; Rain Event</h2>
                <div className="row">
                  <button
                    className="btn sm"
                    onClick={async () => {
                      const res = await api.runSchedule();
                      flash(`Scheduled ${res.assigned.length} bookings (${res.unassigned.length} unassigned).`);
                      loadTab("queue");
                    }}
                  >
                    Run Scheduler
                  </button>
                  <input
                    type="number"
                    value={rainfallMm}
                    onChange={(e) => setRainfallMm(e.target.value)}
                    style={{ width: 72, padding: "6px 8px", borderRadius: 8, border: "1px solid #dfe2d8" }}
                  />
                  <button
                    className="btn amber sm"
                    onClick={async () => {
                      const res = await api.rainEvent(Number(rainfallMm));
                      flash(`Rain (${res.rainfall_mm}mm): ${res.affected_bookings} shifted, ML forecast ${res.forecast.predicted_bookings} bookings, ${res.resolved.assigned.length} re-assigned.`);
                      loadTab("queue");
                    }}
                  >
                    Rain Event (mm)
                  </button>
                </div>
              </div>

              <div className="row" style={{ marginTop: 10 }}>
                <input
                  value={missedPhone}
                  onChange={(e) => setMissedPhone(e.target.value)}
                  placeholder="Farmer phone"
                  style={{ padding: "7px 10px", borderRadius: 8, border: "1px solid #dfe2d8" }}
                />
                <button
                  className="btn secondary sm"
                  onClick={async () => {
                    const res = await api.missedCall(missedPhone, "tractor_rotavator");
                    flash(`Draft created! Mock Hindi SMS: ${res.confirmation_text}`);
                    loadTab("queue");
                  }}
                >
                  Simulate Missed Call
                </button>
              </div>
            </div>

            <div className="card table-wrap">
              <table>
                <thead>
                  <tr><th>#</th><th>Farmer / Village</th><th>Machine</th><th>Date</th><th>Wait</th><th>Rate</th><th>Assigned</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {queue.map((q) => (
                    <tr key={q.booking_id}>
                      <td>{q.position}</td>
                      <td><strong>{q.farmer_name}</strong><br /><small>{q.village} · {q.field_acres ?? "?"} ac</small></td>
                      <td>{q.machine_type}</td>
                      <td>{q.requested_date}</td>
                      <td>{q.waiting_minutes}m</td>
                      <td>{q.agreed_rate ? `Rs ${q.agreed_rate}` : "Std"}</td>
                      <td>{q.machine_code ? `${q.machine_code} / ${q.operator_name}` : "-"}</td>
                      <td><span className={`badge ${q.rain_hold ? "amber" : q.status === "assigned" ? "green" : "gray"}`}>{q.rain_hold ? "rain_hold" : q.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* 3. FLEET + TOOLS */}
        {tab === "fleet_tools" && (
          <div className="grid">
            <div className="card table-wrap">
              <h2>Fleet ({machines.length})</h2>
              <table>
                <thead><tr><th>Code</th><th>Type</th><th>Hrs</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>
                  {machines.map((m) => (
                    <tr key={m.id}>
                      <td><strong>{m.code}</strong></td>
                      <td>{m.type}</td>
                      <td>{m.engine_hours}/{m.service_due_hours}</td>
                      <td><span className={`badge ${m.status === "broken" ? "red" : m.status === "available" ? "green" : "amber"}`}>{m.status}</span></td>
                      <td>
                        {m.status !== "broken" ? (
                          <button
                            className="btn danger sm"
                            onClick={async () => {
                              const res = await api.setMachineStatus(m.id, "broken");
                              flash(`Marked ${res.machine_code} broken! Displaced ${res.displaced_bookings.length} bookings & mock-notified farmers.`);
                              loadTab("fleet_tools");
                            }}
                          >
                            Mark Broken
                          </button>
                        ) : (
                          <button
                            className="btn sm"
                            onClick={async () => {
                              await api.setMachineStatus(m.id, "available");
                              flash(`Restored ${m.code}.`);
                              loadTab("fleet_tools");
                            }}
                          >
                            Restore
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card table-wrap">
              <h2>Tools Board (Rs 300/d · Rs 1000 deposit)</h2>
              <div className="row" style={{ marginBottom: 10 }}>
                <select
                  value={checkoutFarmer}
                  onChange={(e) => setCheckoutFarmer(e.target.value)}
                  style={{ padding: "7px 10px", borderRadius: 8, border: "1px solid #dfe2d8" }}
                >
                  {farmers.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.village})</option>)}
                </select>
              </div>
              <table>
                <thead><tr><th>Tool</th><th>Status</th><th>Holder</th><th>Action</th></tr></thead>
                <tbody>
                  {tools.map((t) => (
                    <tr key={t.id}>
                      <td><strong>{t.code}</strong><br /><small>{t.name}</small></td>
                      <td><span className={`badge ${t.is_late ? "red" : t.status === "loaned" ? "amber" : "green"}`}>{t.is_late ? `LATE ${t.late_days}d` : t.status}</span></td>
                      <td>{t.borrower || "-"}</td>
                      <td>
                        {t.status === "available" ? (
                          <button
                            className="btn sm"
                            onClick={async () => {
                              const res = await api.checkoutTool(t.id, checkoutFarmer, 1);
                              flash(`Checked out ${res.tool_code} to ${res.farmer_name} (Deposit Rs ${res.deposit_held}).`);
                              loadTab("fleet_tools");
                            }}
                          >
                            Out (1d)
                          </button>
                        ) : t.status === "loaned" ? (
                          <div className="row">
                            <input
                              type="number"
                              placeholder="Dmg"
                              value={damageMap[t.id] || "0"}
                              onChange={(e) => setDamageMap((p) => ({ ...p, [t.id]: e.target.value }))}
                              style={{ width: 60, padding: "5px 6px", borderRadius: 7, border: "1px solid #dfe2d8" }}
                            />
                            <button
                              className="btn amber sm"
                              onClick={async () => {
                                const dmg = Number(damageMap[t.id] || 0);
                                const res = await api.checkinTool(t.id, dmg > 0 ? "damaged" : "good", dmg);
                                flash(`Returned ${res.tool_code}. Late Rs ${res.late_fee}, Dmg Rs ${res.damage_deduction}, Refund Rs ${res.deposit_refund}.`);
                                loadTab("fleet_tools");
                              }}
                            >
                              In
                            </button>
                          </div>
                        ) : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4. DASHBOARD + VERIFY */}
        {tab === "dashboard_verify" && (
          <>
            {dashboard && (
              <>
                <div className="grid" style={{ marginBottom: 14 }}>
                  <div className="kpi"><div className="label">Income (No GST)</div><div className="value">Rs {dashboard.total_income}</div></div>
                  <div className="kpi"><div className="label">Total Dues</div><div className="value" style={{ color: "#b45309" }}>Rs {dashboard.total_due}</div></div>
                  <div className="kpi"><div className="label">Avg Utilisation</div><div className="value">{dashboard.avg_utilisation_pct}%</div></div>
                  <div className="kpi"><div className="label">Idle Machines</div><div className="value">{dashboard.idle_machines.length}/{dashboard.total_machines}</div></div>
                </div>

                <div className="grid">
                  <div className="card table-wrap">
                    <h3>Income per Machine</h3>
                    <table>
                      <thead><tr><th>Code</th><th>Jobs</th><th>Util%</th><th>Income</th><th>Net</th></tr></thead>
                      <tbody>
                        {dashboard.income_per_machine.map((m: any) => (
                          <tr key={m.machine_id}>
                            <td><strong>{m.code}</strong></td>
                            <td>{m.jobs_completed}</td>
                            <td>{m.utilisation_pct}%</td>
                            <td>Rs {m.income}</td>
                            <td><strong>Rs {m.net_profit}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="card table-wrap">
                    <h3>Dues by Village</h3>
                    {dashboard.dues_by_village.length === 0 ? (
                      <p style={{ color: "#5a6555", fontSize: "0.88rem" }}>No invoices yet. Close a job first.</p>
                    ) : (
                      <table>
                        <thead><tr><th>Village</th><th>Billed</th><th>Paid</th><th>Due</th></tr></thead>
                        <tbody>
                          {dashboard.dues_by_village.map((v: any) => (
                            <tr key={v.village}>
                              <td><strong>{v.village}</strong></td>
                              <td>Rs {v.billed}</td>
                              <td>Rs {v.paid}</td>
                              <td style={{ color: v.due > 0 ? "#991b1b" : "#14532d", fontWeight: 700 }}>Rs {v.due}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <h3 style={{ marginTop: 14 }}>Operator Pay</h3>
                    <table>
                      <thead><tr><th>Operator</th><th>Hrs</th><th>Pay</th></tr></thead>
                      <tbody>
                        {opPay.map((o) => <tr key={o.operator_id}><td>{o.name}</td><td>{o.hours_worked}</td><td>Rs {o.pay_due}</td></tr>)}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            <div className="card">
              <h2>Tamper Verification (Trust Layer)</h2>
              <button className="btn" onClick={async () => setAuditResult(await api.verifyAudit())}>Verify Audit Chain</button>
              {auditResult && (
                <div className={`verify-banner ${auditResult.valid ? "green" : "red"}`}>
                  <div style={{ fontSize: "1.3rem" }}>
                    {auditResult.valid ? "CHAIN INTACT — VERIFIED GREEN" : "TAMPER DETECTED — RED ALERT"}
                  </div>
                  <div style={{ marginTop: 6, fontSize: "0.9rem" }}>
                    Checked {auditResult.checked_count} entries
                    {auditResult.broken_at_id ? ` · Broken row #${auditResult.broken_at_id}` : ""}
                  </div>
                  {auditResult.reason && <div className="mono" style={{ marginTop: 6 }}>{auditResult.reason}</div>}
                </div>
              )}

              <div className="table-wrap" style={{ marginTop: 14 }}>
                <table>
                  <thead><tr><th>Farmer</th><th>Machine</th><th>Hash</th><th>Action</th></tr></thead>
                  <tbody>
                    {jobs.filter((j) => j.record_hash).map((j) => (
                      <tr key={j.id}>
                        <td>{j.farmer_name}</td>
                        <td>{j.machine_code}</td>
                        <td className="mono">{j.record_hash.slice(0, 16)}...</td>
                        <td><button className="btn secondary sm" onClick={async () => setJobVerifyResult(await api.verifyJob(j.id))}>Verify Job</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {jobVerifyResult && (
                <div className={`verify-banner ${jobVerifyResult.valid ? "green" : "red"}`}>
                  <div>{jobVerifyResult.valid ? "JOB HASH MATCHES" : "JOB HASH MISMATCH / TAMPERED"}</div>
                  <div className="mono">Stored: {jobVerifyResult.stored_hash}</div>
                  <div className="mono">Recomputed: {jobVerifyResult.recomputed_hash}</div>
                  <div style={{ fontSize: "0.84rem", marginTop: 4 }}>
                    On-chain: {jobVerifyResult.chain_verification?.status} (exists: {String(jobVerifyResult.chain_verification?.exists)})
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
