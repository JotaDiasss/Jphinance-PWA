export class CloudHTTPError extends Error {
  constructor(status, code) {
    super(status === 429 ? 'Aguarde antes de tentar novamente.' :
      status === 401 || status === 403 ? 'Entre novamente na sua conta.' :
      'O servidor recusou a solicitação. Confira os dados e tente novamente.');
    this.status = status;
    this.code = code;
  }
}

export class CloudAPI {
  constructor(config, request = (...args) => globalThis.fetch(...args)) {
    const url = new URL(config.url);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
      throw Error('Endereço de sincronização inválido.');
    }
    if (!config.key.startsWith('sb_publishable_')) throw Error('Chave pública de sincronização inválida.');
    this.origin = url.origin;
    this.key = config.key;
    this.request = request;
  }

  async send(path, body, token, method = 'POST') {
    const headers = { 'Content-Type': 'application/json', apikey: this.key };
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await this.request(this.origin + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new CloudHTTPError(response.status, result?.error_code ?? result?.code);
    return result;
  }

  signUp(email, password) { return this.send('/auth/v1/signup', { email, password }); }
  signIn(email, password) { return this.send('/auth/v1/token?grant_type=password', { email, password }); }
  refresh(refreshToken) { return this.send('/auth/v1/token?grant_type=refresh_token', { refresh_token: refreshToken }); }
  async verifyEmail(email, input, type) {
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
    const proof = await this.send('/auth/v1/verify', body);
    if (proof?.user?.email?.toLowerCase() !== email.toLowerCase() || !proof.access_token) {
      throw Error('O e-mail da verificação é diferente do informado.');
    }
    return proof;
  }

  confirm(email, token) { return this.verifyEmail(email, token, 'email'); }
  recover(email) { return this.send('/auth/v1/recover', { email }); }
  user(token) { return this.send('/auth/v1/user', undefined, token, 'GET'); }
  verifyRecovery(email, token) { return this.verifyEmail(email, token, 'recovery'); }
  updatePassword(password, proof) {
    if (!proof?.access_token) throw Error('Verifique o e-mail de recuperação novamente.');
    return this.send('/auth/v1/user', { password }, proof.access_token, 'PUT');
  }
  signOut(token) { return this.send('/auth/v1/logout?scope=local', undefined, token); }
  factors(token) { return this.user(token).then(user => user.factors ?? []); }
  enrollTotp(token) { return this.send('/auth/v1/factors', {factor_type: 'totp', friendly_name: 'Jphinance'}, token); }
  challengeTotp(token, factor) { return this.send('/auth/v1/factors/' + encodeURIComponent(factor) + '/challenge', {}, token); }
  verifyTotp(token, factor, challenge, code) {
    return this.send('/auth/v1/factors/' + encodeURIComponent(factor) + '/verify',
      {challenge_id: challenge, code}, token);
  }
  accountKey(token, master) { return this.send('/rest/v1/rpc/jphinance_account_key', {p_master: master}, token); }
  vault(token, envelope = {}) { return this.send('/rest/v1/rpc/jphinance_vault', envelope, token); }
  pull(token, cursor) { return this.send('/rest/v1/rpc/jphinance_pull', { p_after_cursor: cursor }, token); }
  push(token, operation) { return this.send('/rest/v1/rpc/jphinance_push', operation, token); }
}

export function cloudSession(response) {
  const user = response?.user;
  if (!user?.id || !response.access_token || !response.refresh_token || !Number.isFinite(response.expires_in)) {
    throw Error('O servidor não retornou uma sessão válida.');
  }
  return {
    user: user.id.toLowerCase(), email: user.email,
    access: response.access_token, refresh: response.refresh_token,
    expires: response.expires_at ?? Math.floor(Date.now() / 1000) + response.expires_in
  };
}
