import i18n from "i18next";
import { initReactI18next } from "react-i18next";

const resources = {
  en: {
    translation: {
      appName: "Dharti OS",
      tagline: "Indore Agri Rentals",
      pitch: "Every tractor hour turned into proof a bank will trust.",
      dashboard: "Dashboard",
      queue: "Bookings & Queue",
      scheduler: "Scheduler",
      jobs: "Jobs",
      operator: "Operator PWA",
      tools: "Tools Board",
      fleet: "Fleet & Parts",
      billing: "Billing & EMI",
      passport: "Credit Passport",
      verify: "Audit & Verify",
      notifications: "Notifications",
      settings: "Settings",
      logout: "Sign out",
      login: "Sign in",
      rain100: "Simulate 100 mm Rain",
      assignQueue: "Run Scheduler",
      totalIncome: "Verified Income (No GST)",
      totalDue: "Dues by Village",
      utilisation: "Avg Utilisation",
      idleMachines: "Idle Machines",
      flaggedJobs: "ML Flagged Jobs",
      verifyChain: "Verify Audit Chain",
      offlineSync: "jobs waiting to sync",
      bankVerifier: "Bank Verifier",
      noGst: "No GST on agricultural machine hire",
    },
  },
  hi: {
    translation: {
      appName: "धरती OS",
      tagline: "इंदौर एग्री रेंटल्स",
      pitch: "ट्रैक्टर का हर घंटा — बैंक के लिए भरोसेमंद प्रमाण।",
      dashboard: "डैशबोर्ड",
      queue: "बुकिंग व कतार",
      scheduler: "शेड्यूलर",
      jobs: "जॉब्स",
      operator: "ऑपरेटर ऐप",
      tools: "टूल बोर्ड",
      fleet: "मशीन व पुर्जे",
      billing: "बिलिंग व EMI",
      passport: "क्रेडिट पासपोर्ट",
      verify: "ऑडिट जाँच",
      notifications: "सूचनाएँ",
      settings: "सेटिंग्स",
      logout: "लॉग आउट",
      login: "लॉग इन",
      rain100: "100 mm बारिश सिमुलेट करें",
      assignQueue: "शेड्यूलर चलाएँ",
      totalIncome: "कुल आय (बिना GST)",
      totalDue: "गाँव-वार बकाया",
      utilisation: "औसत उपयोग",
      idleMachines: "खाली मशीनें",
      flaggedJobs: "ML अलर्ट जॉब्स",
      verifyChain: "ऑडिट चेन जाँचें",
      offlineSync: "जॉब्स सिंक होने बाकी हैं",
      bankVerifier: "बैंक सत्यापन",
      noGst: "कृषि मशीन किराए पर कोई GST नहीं",
    },
  },
};

// Initialises English/Hindi i18next toggle persisted in localStorage.
i18n.use(initReactI18next).init({
  resources,
  lng: localStorage.getItem("dharti_lang") || "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export default i18n;
