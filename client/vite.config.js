import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Minimal Vite config so `npm run dev` starts immediately on port 5173.
export default defineConfig({ plugins: [react()], server: { port: 5173 } });
