// Formats rupee amounts using Indian digit grouping (e.g. ₹1,25,000).
export function formatINR(value) {
  const num = Number(value || 0);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(num);
}

// Formats timestamps cleanly in IST (Asia/Kolkata).
export function formatIST(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

// Formats dates without time in IST.
export function formatDateIN(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

// Shortens long SHA-256 or tx hashes cleanly for compact UI badges.
export function shortHash(hash, len = 10) {
  if (!hash) return "—";
  return `${hash.slice(0, len)}…${hash.slice(-6)}`;
}
