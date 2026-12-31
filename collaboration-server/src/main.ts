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

  const shutdown = async (): Promise<void> => {
    await server.close();
    process.exit(0);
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
