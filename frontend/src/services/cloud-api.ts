export interface CloudConfig {url: string; key: string; apiUrl?: string}
export interface UserInfo {id: string; email: string; factors?: Factor[]}
export interface AuthResponse {
  user?: UserInfo;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
}
export interface Session {user: string; email: string; access: string; refresh: string; expires: number}
export interface Factor {id: string; factor_type?: string; status?: string}
export interface TotpSetup extends Factor {totp: {qr_code: string; secret: string; uri?: string}}
export interface RecoveryProof {access_token?: string}
export interface VaultRequest {p_salt?: string; p_nonce?: string; p_wrapped_key?: string}
export interface VaultEnvelope {crypto_version: number; salt: string; nonce: string; wrapped_key: string}
export type VaultReply = {status: 'setup_required'} | (VaultEnvelope & {status: 'ready'; created?: boolean});
export interface CloudChange {
  record_id: string; operation_id: string; deleted: boolean; version: number;
  nonce: string | null; ciphertext: string | null;
}
export interface PullReply {changes: CloudChange[]; next_cursor: number; has_more: boolean}
export interface PushRequest {
  p_operation_id: string; p_record_id: string; p_base_version: number;
  p_deleted: boolean; p_expected_cursor?: number; p_nonce?: string; p_ciphertext?: string;
}
export type PushReply =
  | {status: 'applied'; version: number}
  | {status: 'refresh_required'}
  | {status: 'conflict'; current?: CloudChange | null}
  | {status: 'setup_required'};
type CloudFetch = (url: string, options: RequestInit & {headers: Record<string,string>}) => Promise<Response>;

export class CloudHTTPError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(status === 429 ? 'Aguarde antes de tentar novamente.' :
      status === 401 || status === 403 ? 'Entre novamente na sua conta.' :
      'O servidor recusou a solicitação. Confira os dados e tente novamente.');
  }
}

function checkedOrigin(address: string) {
  const url = new URL(address);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw Error('Endereço de sincronização inválido.');
  }
  return url.origin;
}

export class CloudAPI {
  readonly origin: string;
  readonly key: string;
  readonly apiOrigin?: string;

  constructor(config: CloudConfig, private readonly request: CloudFetch = (...args) => globalThis.fetch(...args)) {
    this.origin = checkedOrigin(config.url);
    if (!config.key.startsWith('sb_publishable_')) throw Error('Chave pública de sincronização inválida.');
    this.key = config.key;
    this.apiOrigin = config.apiUrl ? checkedOrigin(config.apiUrl) : undefined;
  }

  async send<T>(path: string, body?: object, token?: string, method = 'POST', viaAPI = false): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!viaAPI) headers.apikey = this.key;
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await this.request((viaAPI ? this.apiOrigin : this.origin) + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new CloudHTTPError(response.status, result?.error_code ?? result?.code);
    return result as T;
  }

  signUp(email: string, password: string) { return this.send<AuthResponse>('/auth/v1/signup', { email, password }); }
  signIn(email: string, password: string) { return this.send<AuthResponse>('/auth/v1/token?grant_type=password', { email, password }); }
  refresh(refreshToken: string) { return this.send<AuthResponse>('/auth/v1/token?grant_type=refresh_token', { refresh_token: refreshToken }); }
  async verifyEmail(email: string, input: string, type: 'email' | 'recovery') {
    const text = input.trim();
    let body;
    if (/^\d{6,10}$/.test(text)) {
      body = { email, token: text, type };
    } else {
      let url;
      try { url = new URL(text); }
      catch { throw Error('Use o código ou o link original do e-mail do Jphinance.'); }
      const hash = url.searchParams.getAll('token');
      const linkType = url.searchParams.getAll('type');
      const allowed = type === 'email' ? ['email', 'signup'] : ['recovery'];
      if (url.origin !== this.origin || url.username || url.password || url.hash ||
          url.pathname !== '/auth/v1/verify' || hash.length !== 1 || !/^[A-Za-z0-9_-]{16,256}$/.test(hash[0]) ||
          linkType.length !== 1 || !allowed.includes(linkType[0])) {
        throw Error('Use o código ou o link original do e-mail do Jphinance.');
      }
      body = { token_hash: hash[0], type: linkType[0] };
    }
    const proof = await this.send<AuthResponse>('/auth/v1/verify', body);
    if (proof?.user?.email?.toLowerCase() !== email.toLowerCase() || !proof.access_token) {
      throw Error('O e-mail da verificação é diferente do informado.');
    }
    return proof;
  }

  confirm(email: string, token: string) { return this.verifyEmail(email, token, 'email'); }
  recover(email: string) { return this.send('/auth/v1/recover', { email }); }
  user(token: string) { return this.send<UserInfo>('/auth/v1/user', undefined, token, 'GET'); }
  verifyRecovery(email: string, token: string) { return this.verifyEmail(email, token, 'recovery'); }
  updatePassword(password: string, proof: RecoveryProof) {
    if (!proof?.access_token) throw Error('Verifique o e-mail de recuperação novamente.');
    return this.send('/auth/v1/user', { password }, proof.access_token, 'PUT');
  }
  signOut(token: string) { return this.send('/auth/v1/logout?scope=local', undefined, token); }
  factors(token: string) { return this.user(token).then(user => user.factors ?? []); }
  enrollTotp(token: string) { return this.send<TotpSetup>('/auth/v1/factors', {factor_type: 'totp', friendly_name: 'Jphinance'}, token); }
  challengeTotp(token: string, factor: string) { return this.send<{id: string}>('/auth/v1/factors/' + encodeURIComponent(factor) + '/challenge', {}, token); }
  verifyTotp(token: string, factor: string, challenge: string, code: string) {
    return this.send<AuthResponse>('/auth/v1/factors/' + encodeURIComponent(factor) + '/verify',
      {challenge_id: challenge, code}, token);
  }
  accountKey(token: string, master: string) { return this.send<{key: string}>('/rest/v1/rpc/jphinance_account_key', {p_master: master}, token); }
  private rpc<T>(action: 'vault' | 'pull' | 'push', token: string, body: object): Promise<T> {
    return this.apiOrigin
      ? this.send<T>('/v1/' + action, body, token, 'POST', true)
      : this.send<T>('/rest/v1/rpc/jphinance_' + action, body, token);
  }
  vault(token: string, envelope: VaultRequest = {}) { return this.rpc<VaultReply>('vault', token, envelope); }
  pull(token: string, cursor: number) { return this.rpc<PullReply>('pull', token, {p_after_cursor: cursor}); }
  push(token: string, operation: PushRequest) { return this.rpc<PushReply>('push', token, operation); }
}

export function cloudSession(response: AuthResponse): Session {
  const user = response?.user;
  if (!user?.id || !response.access_token || !response.refresh_token || !Number.isFinite(response.expires_in)) {
    throw Error('O servidor não retornou uma sessão válida.');
  }
  return {
    user: user.id.toLowerCase(), email: user.email,
    access: response.access_token, refresh: response.refresh_token,
    expires: response.expires_at ?? Math.floor(Date.now() / 1000) + response.expires_in!
  };
}
