import { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Bell, CalendarRange, ClipboardList, CreditCard, Globe, LayoutDashboard,
  LogOut, Moon, Settings, ShieldCheck, Smartphone, Sun, Tractor, Wrench, Award, FileCheck2,
} from "lucide-react";
import { clearSession, getUser } from "../lib/api.js";

const NAV_ITEMS = [
  { to: "/", labelKey: "dashboard", icon: LayoutDashboard, roles: ["owner", "staff", "mechanic"] },
  { to: "/queue", labelKey: "queue", icon: ClipboardList, roles: ["owner", "staff", "farmer"] },
  { to: "/scheduler", labelKey: "scheduler", icon: CalendarRange, roles: ["owner", "staff"] },
  { to: "/jobs", labelKey: "jobs", icon: FileCheck2, roles: ["owner", "staff", "operator"] },
  { to: "/operator", labelKey: "operator", icon: Smartphone, roles: ["owner", "staff", "operator"] },
  { to: "/tools", labelKey: "tools", icon: Wrench, roles: ["owner", "staff", "mechanic"] },
  { to: "/fleet", labelKey: "fleet", icon: Tractor, roles: ["owner", "staff", "mechanic"] },
  { to: "/billing", labelKey: "billing", icon: CreditCard, roles: ["owner", "staff"] },
  { to: "/passport", labelKey: "passport", icon: Award, roles: ["owner", "staff", "farmer", "bank"] },
  { to: "/verify", labelKey: "verify", icon: ShieldCheck, roles: ["owner", "staff", "bank", "operator"] },
  { to: "/notifications", labelKey: "notifications", icon: Bell, roles: ["owner", "staff", "farmer"] },
  { to: "/settings", labelKey: "settings", icon: Settings, roles: ["owner", "staff", "operator", "farmer", "mechanic", "bank"] },
];

// Main responsive shell: sidebar on desktop, bottom tab bar on mobile, top utility bar.
export default function Layout({ children }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const user = getUser();
  const role = user?.role || "owner";
  const [dark, setDark] = useState(() => localStorage.getItem("dharti_theme") === "dark");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("dharti_theme", dark ? "dark" : "light");
  }, [dark]);

  // Toggles UI language between English and Hindi instantly.
  const toggleLang = () => {
    const next = i18n.language === "hi" ? "en" : "hi";
    i18n.changeLanguage(next);
    localStorage.setItem("dharti_lang", next);
  };

  const links = NAV_ITEMS.filter((item) => item.roles.includes(role));

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-60 md:flex-col md:border-r md:border-[var(--border)] bg-brand-700 text-white dark:bg-[#0d1c16] shrink-0">
        <div className="px-5 py-5 border-b border-white/10">
          <div className="font-display text-xl font-bold tracking-tight">{t("appName")}</div>
          <div className="text-xs text-emerald-200">{t("tagline")}</div>
        </div>
        <nav className="flex-1 space-y-1 p-3 overflow-y-auto">
          {links.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive ? "bg-white text-brand-700 shadow-sm" : "text-emerald-100 hover:bg-white/10"
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{t(item.labelKey)}</span>
              </NavLink>
            );
          })}
        </nav>
        <div className="p-3 border-t border-white/10 text-xs text-emerald-200">
          <div className="font-semibold text-white">{user?.name || "Demo Owner"}</div>
          <div className="uppercase tracking-wide opacity-80">{role}</div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col min-w-0">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/95 px-4 py-2.5 backdrop-blur">
          <div className="flex items-center gap-2 md:hidden">
            <span className="font-display text-lg font-bold text-brand-700 dark:text-emerald-400">{t("appName")}</span>
          </div>
          <div className="hidden md:block text-xs text-[var(--text-muted)]">{t("pitch")}</div>
          <div className="flex items-center gap-2">
            <button onClick={toggleLang} className="surface-muted flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold" title="Switch language">
              <Globe className="h-3.5 w-3.5" /> {i18n.language === "hi" ? "EN" : "हिं"}
            </button>
            <button onClick={() => setDark((d) => !d)} className="surface-muted p-1.5" aria-label="Toggle theme">
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
            </button>
            <NavLink to="/notifications" className="surface-muted p-1.5" aria-label="Notifications">
              <Bell className="h-4 w-4" />
            </NavLink>
            <button
              onClick={() => { clearSession(); navigate("/login"); }}
              className="surface-muted flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold"
            >
              <LogOut className="h-3.5 w-3.5" /> <span className="hidden sm:inline">{user ? t("logout") : t("login")}</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 pb-24 md:p-6 md:pb-8">{children}</main>

        {/* Mobile Bottom Tab Bar */}
        <nav className="fixed bottom-0 left-0 right-0 z-40 flex items-center justify-around border-t border-[var(--border)] bg-[var(--surface)] px-1 py-1.5 md:hidden">
          {links.slice(0, 5).map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center rounded-lg px-2 py-1 text-[10px] font-semibold min-h-[44px] ${
                    isActive ? "text-brand-700 dark:text-emerald-400" : "text-[var(--text-muted)]"
                  }`
                }
              >
                <Icon className="h-5 w-5" />
                <span className="mt-0.5 truncate max-w-[60px]">{t(item.labelKey)}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
