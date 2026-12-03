import { buildApp } from './app.js';
import { readConfig } from './config.js';

try {
  const config = readConfig();
  const app = await buildApp({ config, logger: true });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, async () => {
      await app.close();
    });
  }
  await app.listen({ host: config.host, port: config.port });
} catch {
  console.error('Não foi possível iniciar a API. Verifique a configuração e a porta.');
  process.exitCode = 1;
}
