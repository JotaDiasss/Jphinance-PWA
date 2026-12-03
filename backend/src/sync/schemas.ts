import type { PushRequest, VaultRequest } from './contracts.js';

const cursor = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const uuid = {
  type: 'string',
  pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
} as const;

const nullableString = (minLength: number, maxLength: number) => ({
  anyOf: [{ type: 'string', minLength, maxLength }, { type: 'null' }]
});

export const vaultSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    p_salt: nullableString(24, 24),
    p_nonce: nullableString(16, 16),
    p_wrapped_key: nullableString(64, 64)
  }
} as const;

export const pushSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['p_operation_id', 'p_record_id', 'p_base_version', 'p_deleted'],
  properties: {
    p_operation_id: uuid,
    p_record_id: uuid,
    p_base_version: cursor,
    p_deleted: { type: 'boolean' },
    p_nonce: nullableString(16, 16),
    p_ciphertext: nullableString(24, 87384),
    p_expected_cursor: { anyOf: [cursor, { type: 'null' }] }
  }
} as const;

export const pullSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    p_after_cursor: cursor,
    p_limit: { type: 'integer', minimum: 1, maximum: 100 }
  }
} as const;

function isBase64(value: unknown, minimum: number, maximum = minimum): value is string {
  if (typeof value !== 'string') return false;
  const decoded = Buffer.from(value, 'base64');
  return decoded.length >= minimum && decoded.length <= maximum && decoded.toString('base64') === value;
}

export function validVault(args: VaultRequest): boolean {
  if (args.p_salt == null && args.p_nonce == null && args.p_wrapped_key == null) return true;
  return isBase64(args.p_salt, 16) && isBase64(args.p_nonce, 12) && isBase64(args.p_wrapped_key, 48);
}

export function validPush(args: PushRequest): boolean {
  if (args.p_deleted) return args.p_nonce == null && args.p_ciphertext == null;
  return isBase64(args.p_nonce, 12) && isBase64(args.p_ciphertext, 17, 65536);
}
