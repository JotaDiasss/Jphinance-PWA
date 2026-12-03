import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { PullRequest, PushRequest, VaultRequest } from './contracts.js';
import type { SyncRpc } from './supabase.js';
import { pullSchema, pushSchema, validPush, validVault, vaultSchema } from './schemas.js';

interface SyncRoutesOptions {
  rpc: SyncRpc;
  allowedOrigins: string[];
}

function bearer(request: FastifyRequest): string | undefined {
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(request.headers.authorization ?? '');
  return match?.[1];
}

export const syncRoutes: FastifyPluginAsync<SyncRoutesOptions> = async (app, { rpc, allowedOrigins }) => {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (request.headers.origin !== undefined && !allowedOrigins.includes(request.headers.origin)) {
      await reply.code(403).send({ code: 'ORIGIN_NOT_ALLOWED' });
      return;
    }
    if (!bearer(request)) {
      await reply.header('WWW-Authenticate', 'Bearer').code(401).send({ code: 'AUTH_REQUIRED' });
    }
  });

  app.post<{ Body: VaultRequest }>('/vault', { schema: { body: vaultSchema } }, async (request, reply) => {
    if (!validVault(request.body)) return reply.code(400).send({ code: 'INVALID_VAULT_ENVELOPE' });
    return rpc.invoke('vault', bearer(request)!, request.body);
  });

  app.post<{ Body: PushRequest }>('/push', { schema: { body: pushSchema } }, async (request, reply) => {
    if (!validPush(request.body)) return reply.code(400).send({ code: 'INVALID_RECORD_ENVELOPE' });
    return rpc.invoke('push', bearer(request)!, request.body);
  });

  app.post<{ Body: PullRequest }>('/pull', { schema: { body: pullSchema } }, async (request) => {
    return rpc.invoke('pull', bearer(request)!, request.body);
  });
};
