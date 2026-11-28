import { createApp } from "./app";
import { env } from "./config/env";
import { startScheduler } from "./jobs/scheduler";

const app = createApp();

const PORT = env.port || 3000;

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Health: http://localhost:${PORT}/api/health`);
  console.log(`Swagger: http://localhost:${PORT}/api-docs`);
});

// Nightly jobs (overdue invoices at 01:00 server time); off under NODE_ENV=test.
startScheduler();
