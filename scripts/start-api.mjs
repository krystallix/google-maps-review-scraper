import { startServer } from "../dist/server.js";

startServer().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
