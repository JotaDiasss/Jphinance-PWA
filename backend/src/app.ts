import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import type { ServerConfig } from './config.js';
import { syncRoutes } from './sync/routes.js';
import { RpcError, SupabaseRpc, type SyncRpc } from './sync/supabase.js';

interface AppOptions {
  config: ServerConfig;
  rpc?: SyncRpc;
  logger?: boolean;
}

export async function buildApp({ config, rpc, logger = false }: AppOptions) {
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 100 * 1024,
    requestTimeout: 20000,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false, useDefaults: false } }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof RpcError) {
      if (error.statusCode === 401) reply.header('WWW-Authenticate', 'Bearer');
      return reply.code(error.statusCode).send({ code: error.code });
    }
    const candidate = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;
    const status = typeof candidate === 'number' && candidate >= 400 && candidate < 500 ? candidate : 500;
    if (status === 500) app.log.error('Unexpected server error.');
    const code = status === 413 ? 'PAYLOAD_TOO_LARGE' :
      status === 415 ? 'UNSUPPORTED_MEDIA_TYPE' :
      status < 500 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR';
    return reply.code(status).send({ code });
  });

  await app.register(cors, {
    origin: config.allowedOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    credentials: false,
    maxAge: 600
  });

  app.get('/health', async (_request, reply) => reply.header('Cache-Control', 'no-store').send({ status: 'ok' }));
  await app.register(syncRoutes, {
    prefix: '/v1',
    rpc: rpc ?? new SupabaseRpc(config.supabase),
    allowedOrigins: config.allowedOrigins
  });
  return app;
}
