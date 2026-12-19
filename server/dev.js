import { spawn } from "node:child_process";

// Runs the Express API and Postgres event worker together for `npm run dev`.
const api = spawn(process.execPath, ["--watch", "index.js"], { stdio: "inherit" });
const worker = spawn(process.execPath, ["src/worker.js"], { stdio: "inherit" });

// Ensures child processes exit cleanly when the developer hits Ctrl+C.
const stop = () => { api.kill(); worker.kill(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
