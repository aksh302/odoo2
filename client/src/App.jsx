import { useState } from "react";
import IntakeTab from "./components/IntakeTab.jsx";
import QueueTab from "./components/QueueTab.jsx";
import JobsTab from "./components/JobsTab.jsx";
import ToolsTab from "./components/ToolsTab.jsx";
import FleetTab from "./components/FleetTab.jsx";
import OwnerTab from "./components/OwnerTab.jsx";

const ROLE_TABS = {
  Staff: ["INTAKE", "QUEUE", "JOBS", "TOOLS", "FLEET"],
  Operator: ["JOBS", "QUEUE"],
  Owner: ["OWNER", "FLEET", "QUEUE", "JOBS", "TOOLS", "INTAKE"],
};

// Renders the single-page shell, top tab bar, and role dropdown that only toggles visible tabs.
export default function App() {
  const [role, setRole] = useState("Owner");
  const tabs = ROLE_TABS[role];
  const [tab, setTab] = useState(tabs[0]);

  // Switches role and jumps to the first tab allowed for that role.
  const onRoleChange = (nextRole) => {
    setRole(nextRole);
    if (!ROLE_TABS[nextRole].includes(tab)) setTab(ROLE_TABS[nextRole][0]);
  };

  return (
    <div>
      <header>
        <div><strong>Dharti Simple</strong> <small>Indore Agri Rentals</small></div>
        <nav>
          {tabs.map((t) => (
            <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
        <select value={role} onChange={(e) => onRoleChange(e.target.value)} aria-label="Role">
          <option>Staff</option>
          <option>Operator</option>
          <option>Owner</option>
        </select>
      </header>
      <main>
        {tab === "INTAKE" && <IntakeTab />}
        {tab === "QUEUE" && <QueueTab />}
        {tab === "JOBS" && <JobsTab />}
        {tab === "TOOLS" && <ToolsTab />}
        {tab === "FLEET" && <FleetTab />}
        {tab === "OWNER" && <OwnerTab />}
      </main>
    </div>
  );
}
