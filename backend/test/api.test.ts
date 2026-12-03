import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import type { ServerConfig } from '../src/config.js';
import { SupabaseRpc } from '../src/sync/supabase.js';

const config: ServerConfig = {
  supabase: { origin: 'https://example.supabase.co', publishableKey: 'sb_publishable_test' },
  allowedOrigins: ['https://example.com'],
  host: '127.0.0.1',
  port: 3000
};

const headers = { authorization: 'Bearer synthetic.test.signature', origin: 'https://example.com' };
const encoded = (bytes: number) => Buffer.alloc(bytes).toString('base64');
const push = {
  p_operation_id: 'A0000000-0000-4000-8000-000000000001',
  p_record_id: 'B0000000-0000-4000-8000-000000000002',
  p_base_version: 0,
  p_deleted: false,
  p_nonce: encoded(12),
  p_ciphertext: encoded(17),
  p_expected_cursor: 1
};

async function fixture(respond: () => Response | Promise<Response> = () => Response.json({ status: 'ok' })) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return respond();
  };
  const app = await buildApp({ config, rpc: new SupabaseRpc(config.supabase, fetcher) });
  return { app, calls };
}

test('configuration uses publishable keys and validates explicit origins', () => {
  const env = {
    JPHINANCE_SUPABASE_URL: 'https://example.supabase.co',
    JPHINANCE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    JPHINANCE_ALLOWED_ORIGINS: 'https://example.com, http://localhost:5173'
  };
  assert.deepEqual(readConfig(env).allowedOrigins, ['https://example.com', 'http://localhost:5173']);
  assert.throws(() => readConfig({ ...env, JPHINANCE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test' }));
  assert.throws(() => readConfig({ ...env, JPHINANCE_ALLOWED_ORIGINS: '*' }));
  assert.throws(() => readConfig({ ...env, JPHINANCE_SUPABASE_URL: 'https://example.com/rpc' }));
});

test('health returns only status and does not access Supabase', async t => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: 'ok' });
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(calls.length, 0);
});

test('missing and malformed bearer credentials are rejected before forwarding', async t => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  for (const authorization of [undefined, 'not a bearer', 'Bearer invalid']) {
    const response = await app.inject({
      method: 'POST', url: '/v1/pull', payload: {},
      headers: authorization ? { authorization } : {}
    });
    assert.equal(response.statusCode, 401);
  }
  assert.equal(calls.length, 0);
});

test('vault, push and pull preserve user identity, RPC parameters and encrypted results', async t => {
  const results = [
    { status: 'ready', created: false, salt: encoded(16), nonce: encoded(12), wrapped_key: encoded(48) },
    { status: 'conflict', current: null },
    { changes: [], next_cursor: 7, has_more: false }
  ];
  let index = 0;
  const { app, calls } = await fixture(() => Response.json(results[index++]));
  t.after(() => app.close());
  const operations = [
    ['vault', { p_salt: encoded(16), p_nonce: encoded(12), p_wrapped_key: encoded(48) }],
    ['push', push],
    ['pull', { p_after_cursor: 7, p_limit: 100 }]
  ] as const;
  for (const [i, [name, args]] of operations.entries()) {
    const response = await app.inject({ method: 'POST', url: '/v1/' + name, headers, payload: args });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.json(), results[i]);
    const call = calls[i]!;
    assert.equal(call.url, config.supabase.origin + '/rest/v1/rpc/jphinance_' + name);
    assert.deepEqual(JSON.parse(String(call.init?.body)), args);
    const forwarded = new Headers(call.init?.headers);
    assert.equal(forwarded.get('Authorization'), headers.authorization);
    assert.equal(forwarded.get('apikey'), config.supabase.publishableKey);
    assert.equal(call.init?.redirect, 'error');
  }
});

test('validates schema, safe cursor, exact ciphertext sizes and deletion envelope', async t => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const invalid = [
    ['push', { ...push, p_record_id: 'not-a-uuid' }],
    ['push', { ...push, p_base_version: Number.MAX_SAFE_INTEGER + 1 }],
    ['push', { ...push, p_base_version: '0' }],
    ['push', { ...push, p_deleted: 'true' }],
    ['push', { ...push, p_nonce: '!!!!!!!!!!!!!!!!' }],
    ['push', { ...push, p_ciphertext: encoded(16) }],
    ['push', { ...push, p_ciphertext: encoded(65537) }],
    ['push', { ...push, p_deleted: true }],
    ['push', { ...push, user_id: 'spoofed' }],
    ['pull', { p_limit: 101 }],
    ['pull', { p_after_cursor: -1 }],
    ['vault', { p_salt: encoded(16) }],
    ['vault', { p_salt: encoded(16), p_nonce: encoded(12), p_wrapped_key: 'a'.repeat(64) + '=' }]
  ] as const;
  for (const [operation, payload] of invalid) {
    const response = await app.inject({ method: 'POST', url: '/v1/' + operation, headers, payload });
    assert.equal(response.statusCode, 400, operation + ' invalid payload');
  }
  assert.equal(calls.length, 0);
  for (const payload of [
    { ...push, p_deleted: true, p_nonce: null, p_ciphertext: null },
    { ...push, p_ciphertext: encoded(65536) }
  ]) {
    const response = await app.inject({ method: 'POST', url: '/v1/push', headers, payload });
    assert.equal(response.statusCode, 200);
  }
  assert.equal(calls.length, 2);
});

test('does not trust token claims locally and preserves upstream auth failure', async t => {
  const { app, calls } = await fixture(() => Response.json({
    code: '42501', message: 'private upstream diagnostic'
  }, { status: 403 }));
  t.after(() => app.close());
  const response = await app.inject({ method: 'POST', url: '/v1/pull', headers, payload: {} });
  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.json(), { code: '42501' });
  assert.equal(calls.length, 1);
  assert.ok(!response.body.includes('private upstream diagnostic'));
});

test('each account forwards its own bearer token, even for concurrent requests', async t => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const credentials = ['Bearer account.one.signature', 'Bearer account.two.signature'];
  const responses = await Promise.all(credentials.map(authorization => app.inject({
    method: 'POST', url: '/v1/pull',
    headers: { ...headers, authorization },
    payload: { p_after_cursor: 0 }
  })));
  assert.ok(responses.every(response => response.statusCode === 200));
  assert.deepEqual(calls.map(call => new Headers(call.init?.headers).get('Authorization')).sort(),
    credentials.sort());
});

test('preflight only allows explicitly configured origins and disallowed origin never reaches RPC', async t => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const response = await app.inject({
    method: 'OPTIONS', url: '/v1/pull',
    headers: {
      origin: headers.origin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'Authorization, Content-Type'
    }
  });
  assert.equal(response.statusCode, 204);
  assert.equal(response.headers['access-control-allow-origin'], headers.origin);
  const denied = await app.inject({
    method: 'POST', url: '/v1/pull', headers: { ...headers, origin: 'https://other.example' }, payload: {}
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers['access-control-allow-origin'], undefined);
  assert.equal(calls.length, 0);
});

test('network errors and malformed upstream results do not leak diagnostics', async t => {
  for (const respond of [
    () => { throw new Error('private network error'); },
    () => new Response('private upstream response')
  ]) {
    const { app } = await fixture(respond);
    t.after(() => app.close());
    const response = await app.inject({ method: 'POST', url: '/v1/pull', headers, payload: {} });
    assert.equal(response.statusCode, 502);
    assert.ok(!response.body.includes('private'));
  }
});

test('API excludes the account key and does not expose credentials to unrelated endpoints', async t => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const response = await app.inject({
    method: 'POST', url: '/v1/account-key', headers, payload: { p_master: encoded(32) }
  });
  assert.equal(response.statusCode, 404);
  assert.equal(calls.length, 0);
});
