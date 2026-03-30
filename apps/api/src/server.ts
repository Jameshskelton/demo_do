import { createApiDependencies } from "./index.js";
import { createApiServer } from "./app.js";

const { config, pool, spacesClient, uploadsService, jobsService, repository } = createApiDependencies();

const server = createApiServer({
  uploadsService,
  jobsService,
  repository
});

server.listen(config.env.API_PORT, "0.0.0.0", () => {
  console.log(`API server listening on http://0.0.0.0:${config.env.API_PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    server.close();
    await pool.end();
    spacesClient.destroy();
    process.exit(0);
  });
}
