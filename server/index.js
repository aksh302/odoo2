import express from "express";
import cors from "cors";
import { seed } from "./seed.js";
import { router } from "./routes.js";

const PORT = process.env.PORT || 4000;

// Creates and configures the Express app with CORS and JSON parsing.
export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use(router);
  return app;
}

// Seeds the in-memory store on every boot so demos always start clean.
seed();
const app = createApp();
app.listen(PORT, () => console.log(`Dharti Simple API running on http://localhost:${PORT}`));
