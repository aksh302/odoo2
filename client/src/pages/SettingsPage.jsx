import { useTranslation } from "react-i18next";
import { getUser } from "../lib/api.js";
import { Button, Card } from "../components/ui.jsx";

// Settings page for language toggle, theme switch, and session inspection.
export default function SettingsPage() {
  const { i18n } = useTranslation();
  const user = getUser();

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="font-display text-2xl font-bold">Settings</h1>
      <Card className="space-y-3">
        <div className="flex items-center justify-between">
          <div><div className="font-semibold text-sm">Language / भाषा</div><div className="text-xs text-[var(--text-muted)]">Switch UI labels between English and Hindi.</div></div>
          <div className="flex gap-2">
            <Button size="sm" variant={i18n.language === "en" ? "primary" : "outline"} onClick={() => { i18n.changeLanguage("en"); localStorage.setItem("dharti_lang", "en"); }}>English</Button>
            <Button size="sm" variant={i18n.language === "hi" ? "primary" : "outline"} onClick={() => { i18n.changeLanguage("hi"); localStorage.setItem("dharti_lang", "hi"); }}>हिंदी</Button>
          </div>
        </div>
      </Card>
      <Card className="space-y-1 text-sm">
        <div className="font-semibold">Current Session</div>
        <div className="text-xs text-[var(--text-muted)]">Name: {user?.name || "Demo Owner"} · Role: {user?.role || "owner"}</div>
        <div className="text-xs text-[var(--text-muted)]">API URL: {import.meta.env.VITE_API_URL || "http://localhost:4000"}</div>
      </Card>
    </div>
  );
}
