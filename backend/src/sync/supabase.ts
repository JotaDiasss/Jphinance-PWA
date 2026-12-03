import type { SupabaseConfig } from '../config.js';
import type { SyncContracts, SyncOperation } from './contracts.js';

const rpcNames = {
  vault: 'jphinance_vault',
  push: 'jphinance_push',
  pull: 'jphinance_pull'
} as const;

export class RpcError extends Error {
  constructor(readonly statusCode: number, readonly code: string) {
    super('The synchronization service could not complete the request.');
    this.name = 'RpcError';
  }
}

export interface SyncRpc {
  invoke<Operation extends SyncOperation>(
    operation: Operation,
    token: string,
    args: SyncContracts[Operation]['arguments']
  ): Promise<SyncContracts[Operation]['result']>;
}

export class SupabaseRpc implements SyncRpc {
  constructor(
    private readonly config: SupabaseConfig,
    private readonly request: typeof fetch = globalThis.fetch
  ) {}

  async invoke<Operation extends SyncOperation>(
    operation: Operation,
    token: string,
    args: SyncContracts[Operation]['arguments']
  ): Promise<SyncContracts[Operation]['result']> {
    let response: Response;
    try {
      response = await this.request(
        this.config.origin + '/rest/v1/rpc/' + rpcNames[operation],
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: this.config.publishableKey,
            Authorization: 'Bearer ' + token
          },
          body: JSON.stringify(args),
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(15000)
        }
      );
    } catch (error) {
      const timedOut = error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name);
      throw new RpcError(timedOut ? 504 : 502, timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE');
    }

    let result: unknown;
    try {
      result = await response.json();
    } catch {
      if (response.ok) throw new RpcError(502, 'UPSTREAM_INVALID_RESPONSE');
    }
    if (!response.ok) {
      const candidate = result && typeof result === 'object' && 'code' in result ? result.code :
        result && typeof result === 'object' && 'error_code' in result ? result.error_code : undefined;
      const code = typeof candidate === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(candidate)
        ? candidate : 'UPSTREAM_ERROR';
      const status = response.status >= 400 && response.status < 500 ? response.status : 502;
      throw new RpcError(status, code);
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw new RpcError(502, 'UPSTREAM_INVALID_RESPONSE');
    }
    return result as SyncContracts[Operation]['result'];
  }
}
