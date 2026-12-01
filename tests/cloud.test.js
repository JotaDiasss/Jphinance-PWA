import assert from 'node:assert/strict';
import test from 'node:test';
import { CloudAPI } from '../src/services/cloud-api.js';
import { cloudRecordID, newCloudVault, openCloudRecord, sealCloudRecord, unlockCloudVault } from '../src/services/cloud-crypto.js';
import { appendCloudChanges, cloudRows, emptyCloudState } from '../src/services/cloud-sync.js';
import { content, value } from '../src/domain/ledger.js';

const account = '85e4f959-af4f-44c6-9b94-25c79ada2762';

test('requisição padrão chama fetch com contexto de Window', async () => {
  const original = globalThis.fetch;
  let called = false;
  globalThis.fetch = function () {
    assert.equal(this, globalThis);
    called = true;
    return Promise.resolve(Response.json({}));
  };
  try {
    await new CloudAPI({url: 'https://pilot.supabase.co', key: 'sb_publishable_test'}).recover('teste@example.test');
    assert.ok(called);
  } finally {
    globalThis.fetch = original;
  }
});

test('Authenticator exige desafio e código antes de obter a sessão de segundo fator', async () => {
  const calls = [];
  const api = new CloudAPI({url: 'https://pilot.supabase.co', key: 'sb_publishable_test'}, async (url, options) => {
    calls.push({path: new URL(url).pathname, token: options.headers.Authorization, body: options.body && JSON.parse(options.body)});
    if (url.endsWith('/auth/v1/user')) return Response.json({factors: [{id: 'factor', factor_type: 'totp', status: 'verified'}]});
    if (url.endsWith('/challenge')) return Response.json({id: 'challenge'});
    if (url.endsWith('/verify')) return Response.json({access_token: 'aal2', refresh_token: 'refresh', expires_in: 3600});
    throw Error('Unexpected request');
  });
  assert.equal((await api.factors('aal1'))[0].id, 'factor');
  const challenge = await api.challengeTotp('aal1', 'factor');
  const session = await api.verifyTotp('aal1', 'factor', challenge.id, '123456');
  assert.equal(session.access_token, 'aal2');
  assert.deepEqual(calls.map(call => [call.path, call.token]), [
    ['/auth/v1/user', 'Bearer aal1'],
    ['/auth/v1/factors/factor/challenge', 'Bearer aal1'],
    ['/auth/v1/factors/factor/verify', 'Bearer aal1']
  ]);
  assert.deepEqual(calls[2].body, {challenge_id: 'challenge', code: '123456'});
});

test('código de recuperação e envelopes vinculam os registros à conta e à operação', async () => {
  const vault = await newCloudVault(account);
  const envelope = {
    crypto_version: 1, salt: vault.request.p_salt, nonce: vault.request.p_nonce, wrapped_key: vault.request.p_wrapped_key
  };
  const recovered = await unlockCloudVault(account.toUpperCase(), envelope, vault.code);
  const other = await newCloudVault(account);
  const id = await cloudRecordID(vault.keys, 'budget');
  assert.notEqual(id, await cloudRecordID(other.keys, 'budget'));
  assert.equal(id, await cloudRecordID(recovered, 'budget'));
  const op = crypto.randomUUID();
  const value = content('budget', 50231);
  const packet = await sealCloudRecord(account, vault.keys, op, id, 'budget', value);
  const change = { operation_id: op, record_id: id, nonce: packet.p_nonce, ciphertext: packet.p_ciphertext };
  assert.deepEqual(await openCloudRecord(account, recovered, change), {key: 'budget', value});
  await assert.rejects(openCloudRecord(account, recovered, {...change, operation_id: crypto.randomUUID()}));
  await assert.rejects(unlockCloudVault(crypto.randomUUID(), envelope, vault.code), /recuperação/);
});

test('a fila encadeia edições locais e deixa retiradas recusadas fora do saldo projetado', () => {
  const state = emptyCloudState();
  const id = crypto.randomUUID();
  state.cursor = 3;
  state.heads[id] = {key: 'budget', version: 2, value: content('budget', 100)};
  appendCloudChanges(state, [
    {record: id, key: 'budget', value: content('budget', 200)},
    {record: id, key: 'budget', value: content('budget', 300)}
  ]);
  assert.equal(state.queue[0].base, 2);
  assert.equal(state.queue[1].dependsOn, state.queue[0].operation);
  assert.equal(value(cloudRows(state).budget, 'budget'), 300);
  state.queue[1].conflict = 'balance';
  assert.equal(value(cloudRows(state).budget, 'budget'), 200);
});

test('confirmação aceita só links do projeto e recuperação exige o mesmo e-mail', async () => {
  const email = 'teste@example.test';
  const origin = 'https://pilot.supabase.co';
  const requests = [];
  const api = new CloudAPI({url: origin, key: 'sb_publishable_test'}, async (url, options) => {
    requests.push({url, body: JSON.parse(options.body)});
    return Response.json({user: {email}, access_token: 'fixture'});
  });
  const hash = '0123456789abcdef0123456789abcdef';
  await api.confirm(email, '123456');
  await api.confirm(email, origin + '/auth/v1/verify?token=' + hash + '&type=signup');
  assert.deepEqual(requests.map(call => call.body), [
    {email, token: '123456', type: 'email'},
    {token_hash: hash, type: 'signup'}
  ]);
  await assert.rejects(api.confirm(email, 'https://other.example/auth/v1/verify?token=' + hash + '&type=signup'), /link original/);
  await assert.rejects(api.verifyRecovery(email, origin + '/auth/v1/verify?token=' + hash + '&type=signup'), /link original/);
  await assert.rejects(api.verifyRecovery('other@example.test', origin + '/auth/v1/verify?token=' + hash + '&type=recovery'), /diferente/);
  assert.equal(requests.length, 3);
  assert.ok(requests.every(call => call.url === origin + '/auth/v1/verify'));
});

test('falha ao salvar senha permite tentar novamente com a mesma verificação', async () => {
  const origin = 'https://pilot.supabase.co';
  const calls = [];
  const api = new CloudAPI({url: origin, key: 'sb_publishable_test'}, async (url, options) => {
    calls.push({url, method: options.method});
    if (url.endsWith('/auth/v1/verify')) return Response.json({user: {email: 'teste@example.test'}, access_token: 'proof'});
    return calls.length === 2 ? Response.json({code: 'temporarily_unavailable'}, {status: 503}) : Response.json({});
  });
  const proof = await api.verifyRecovery('teste@example.test', '123456');
  await assert.rejects(api.updatePassword('nova-senha-segura', proof), /servidor/);
  await api.updatePassword('nova-senha-segura', proof);
  assert.deepEqual(calls.map(call => [new URL(call.url).pathname, call.method]), [
    ['/auth/v1/verify', 'POST'], ['/auth/v1/user', 'PUT'], ['/auth/v1/user', 'PUT']
  ]);
});
