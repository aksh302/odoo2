import { createApp } from "./src/index.js";

const PORT = Number(process.env.PORT || 4000);
// Thin entry shim so `npm run dev` stays consistent with `server/index.js`.
createApp().listen(PORT, () => console.log(`Dharti OS API listening on http://localhost:${PORT}`));
