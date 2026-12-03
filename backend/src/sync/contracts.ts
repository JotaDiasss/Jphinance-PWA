export interface VaultRequest {
  p_salt?: string | null;
  p_nonce?: string | null;
  p_wrapped_key?: string | null;
}

export interface PushRequest {
  p_operation_id: string;
  p_record_id: string;
  p_base_version: number;
  p_deleted: boolean;
  p_nonce?: string | null;
  p_ciphertext?: string | null;
  p_expected_cursor?: number | null;
}

export interface PullRequest {
  p_after_cursor?: number;
  p_limit?: number;
}

interface EncryptedChange {
  version: number;
  operation_id: string;
  record_id: string;
  deleted: boolean;
  nonce: string | null;
  ciphertext: string | null;
}

export interface VaultResponse {
  status: 'setup_required' | 'ready';
  created?: boolean;
  crypto_version?: number;
  salt?: string | null;
  nonce?: string | null;
  wrapped_key?: string | null;
}

export type PushResponse =
  | { status: 'applied'; version: number }
  | { status: 'conflict'; current: EncryptedChange | null }
  | { status: 'refresh_required' | 'setup_required' };

export interface PullResponse {
  changes: EncryptedChange[];
  next_cursor: number;
  has_more: boolean;
}

export interface SyncContracts {
  vault: { arguments: VaultRequest; result: VaultResponse };
  push: { arguments: PushRequest; result: PushResponse };
  pull: { arguments: PullRequest; result: PullResponse };
}

export type SyncOperation = keyof SyncContracts;
