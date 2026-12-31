import { createCollaborationServer, loadConfigFromEnv } from './startup.js';

async function main(): Promise<void> {
  const config = loadConfigFromEnv(process.env);
  const server = await createCollaborationServer(config);

  // Log only safe configuration, never tokens or keys.
  console.log(
    JSON.stringify({
      event: 'collaboration_server_started',
      host: server.host,
      port: server.port,
      revalidationIntervalMs: config.revalidationIntervalMs,
    }),
  );

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      const report = await server.close();
      console.log(JSON.stringify({
        event: 'collaboration_server_stopped',
        persisted: report.flushed,
        outstanding: report.outstanding,
        rooms: report.rooms,
      }));
      process.exit(report.flushed ? 0 : 1);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown shutdown error';
      console.error(JSON.stringify({ event: 'collaboration_server_stop_failed', message }));
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  console.error(JSON.stringify({ event: 'collaboration_server_start_failed', message }));
  process.exit(1);
});
