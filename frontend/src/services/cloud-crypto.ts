import { b64, un64 } from '../domain/ledger.js';
import { normalizeValue } from './backup.js';
import type { LedgerValue } from '../domain/ledger.js';
import type { CloudChange, VaultEnvelope } from './cloud-api.js';

export interface VaultKeys {encryption: CryptoKey; identifier: CryptoKey}
export interface DecodedRecord {key: string; value: LedgerValue}

const utf8 = new TextEncoder();
const text = new TextDecoder('utf-8', { fatal: true });
const recoveryPrefix = 'JP1-';
const invalidKey = () => new Error('Código de recuperação inválido.');

function recoveryBytes(code: string) {
  const trimmed = code.trim();
  if (!/^JP1-[A-Za-z0-9_-]{43}$/.test(trimmed)) throw invalidKey();
  const bytes = un64(trimmed.slice(recoveryPrefix.length).replaceAll('-', '+').replaceAll('_', '/') + '=');
  if (bytes.length !== 32 || recoveryCode(bytes) !== trimmed) throw invalidKey();
  return bytes;
}

const recoveryCode = (bytes: Uint8Array) => recoveryPrefix + b64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=$/, '');
const aad = (purpose: string, ...ids: string[]) => utf8.encode([purpose, ...ids.map(id => id.toLowerCase())].join('|'));
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

async function derive(secret: BufferSource, salt: BufferSource, info: string) {
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(info) }, material, 256);
}

async function aes(bytes: BufferSource) {
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function vaultKeys(master: BufferSource): Promise<VaultKeys> {
  const salt = utf8.encode('jphinance.keys.v1');
  const [encryption, identifier] = await Promise.all([
    derive(master, salt, 'record-encryption'),
    derive(master, salt, 'record-id')
  ]);
  return {
    encryption: await aes(encryption),
    identifier: await crypto.subtle.importKey('raw', identifier, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  };
}

async function wrappingKey(secret: BufferSource, salt: BufferSource) {
  return aes(await derive(secret, salt, 'jphinance:vault-wrap:v1'));
}

export async function newCloudVault(user: string) {
  const master = random(32);
  const secret = random(32);
  const salt = random(16);
  const nonce = random(12);
  const wrapped = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv: nonce, additionalData: aad('jphinance.vault.v1', user)
  }, await wrappingKey(secret, salt), master);
  return {
    code: recoveryCode(secret),
    keys: await vaultKeys(master),
    request: { p_salt: b64(salt), p_nonce: b64(nonce), p_wrapped_key: b64(wrapped) }
  };
}

export async function unlockCloudVault(user: string, envelope: VaultEnvelope, code: string) {
  const secret = recoveryBytes(code);
  try {
    if (envelope.crypto_version !== 1) throw invalidKey();
    const salt = un64(envelope.salt);
    const nonce = un64(envelope.nonce);
    const wrapped = un64(envelope.wrapped_key);
    if (salt.length !== 16 || nonce.length !== 12 || wrapped.length !== 48) throw invalidKey();
    const master = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: nonce, additionalData: aad('jphinance.vault.v1', user)
    }, await wrappingKey(secret, salt), wrapped);
    return vaultKeys(master);
  } catch {
    throw invalidKey();
  }
}

export async function cloudRecordID(keys: VaultKeys, key: string) {
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', keys.identifier, utf8.encode(key)));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function sealCloudRecord(user: string, keys: VaultKeys, operation: string, record: string, key: string, value: LedgerValue) {
  const nonce = random(12);
  const plaintext = utf8.encode(JSON.stringify({ key, value }));
  if (plaintext.length + 16 > 65536) throw Error('O registro excede o tamanho permitido para sincronização.');
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: 'AES-GCM', iv: nonce, additionalData: aad('jphinance.change.v1', user, record, operation)
  }, keys.encryption, plaintext));
  const encoded = [];
  for (let offset = 0; offset < ciphertext.length; offset += 24576) {
    encoded.push(b64(ciphertext.subarray(offset, offset + 24576)));
  }
  return { p_nonce: b64(nonce), p_ciphertext: encoded.join('') };
}

export async function openCloudRecord(user: string, keys: VaultKeys, change: Pick<CloudChange,'operation_id' | 'record_id' | 'nonce' | 'ciphertext'>): Promise<DecodedRecord> {
  if (typeof change.nonce !== 'string' || typeof change.ciphertext !== 'string') throw Error('Registro de sincronização inválido.');
  const plaintext = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: un64(change.nonce),
    additionalData: aad('jphinance.change.v1', user, change.record_id, change.operation_id)
  }, keys.encryption, un64(change.ciphertext));
  const row = JSON.parse(text.decode(plaintext));
  if (typeof row?.key !== 'string' || Object.keys(row.value ?? {}).length !== 1 ||
      await cloudRecordID(keys, row.key) !== change.record_id.toLowerCase()) throw Error('Registro de sincronização inválido.');
  return {key: row.key, value: normalizeValue(row.key, row.value)};
}
