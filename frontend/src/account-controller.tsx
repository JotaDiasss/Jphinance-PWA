import type { ReactNode } from 'react';
import { cloudSession, type Session } from './services/cloud-api.js';
import { cloudRecordID, vaultKeys } from './services/cloud-crypto.js';
import { openCloudStore, type CloudProfile } from './services/cloud-store.js';
import { CloudSync, cloudRows, emptyCloudState } from './services/cloud-sync.js';
import * as L from './domain/ledger.js';
import { loadState } from './services/storage.js';
import { Field, formText, emailField, passwordField, emailCode } from './ui/forms.js';
import type { Controller } from './controller.js';

type Submit = (form: FormData) => unknown | Promise<unknown>;
type RecoveryProof = {access_token: string};
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir.';
type AccountHost = Pick<Controller, 'cloudAPI' | 'cloudStore' | 'cloud' | 'rows' |
  'cloudMessage' | 'cloudLoading' | 'modalState' | 'submittingAccount' | 'render' |
  'sync' | 'modal' | 'closeEditor' | 'status' | 'restoreLocalData'>;

export class AccountController {
  private authRedirect = new URLSearchParams(location.hash.slice(1));

  constructor(private readonly host: AccountHost) {
    if (this.authRedirect.has('access_token') || this.authRedirect.has('error')) {
      history.replaceState(history.state, '', location.pathname + location.search);
    }
  }

  async restoreAccount() {
    if (!this.host.cloudAPI) return this.host.sync();
    try {
      this.host.cloudStore = await openCloudStore(this.host.cloudAPI.origin);
      const profile = await this.host.cloudStore.active();
      if (profile?.session && profile.keys && profile.keyTag) this.useAccount(profile);
    } catch { this.host.cloudMessage = 'Não foi possível abrir os dados da conta.'; }
    finally {
      this.host.cloudLoading = false;
      this.host.render();
      void this.host.sync();
      await this.handleAuthRedirect();
    }
  }

  private async handleAuthRedirect() {
    if (!this.host.cloudAPI || !this.host.cloudStore) return;
    const type = this.authRedirect.get('type');
    const access = this.authRedirect.get('access_token');
    if (this.authRedirect.has('error')) {
      this.host.cloudMessage = 'O link de e-mail expirou ou não pôde ser confirmado. Solicite uma nova mensagem.';
    } else if (access && (type === 'signup' || type === 'email')) {
      this.host.cloudMessage = 'E-mail confirmado. Entre com o e-mail e a senha que você escolheu.';
    } else if (access && type === 'recovery') {
      try {
        const user = await this.host.cloudAPI.user(access);
        if (!user?.email) throw Error('O link de recuperação não contém uma conta válida.');
        this.recoveryModal(user.email, {access_token: access});
      } catch (error) { this.host.cloudMessage = errorText(error); }
    }
    this.host.render();
  }

  private useAccount(profile: CloudProfile) {
    if (!this.host.cloudAPI || !this.host.cloudStore) throw Error('Não foi possível abrir a conta.');
    if (this.host.cloud) this.host.cloud.stopped = true;
    this.host.cloud = new CloudSync(this.host.cloudAPI, this.host.cloudStore, profile, account => {
      if (this.host.cloud === account) { this.host.rows = account.rows; this.host.render(); }
    });
    this.host.rows = this.host.cloud.rows;
  }

  private async openAccount(session: Session) {
    const api = this.host.cloudAPI, store = this.host.cloudStore;
    if (!api || !store) throw Error('Não foi possível abrir a conta.');
    if (this.host.cloud && this.host.cloud.user !== session.user) throw Error('Saia da conta atual antes de entrar em outra.');
    const profile = await store.profile(session.user);
    if (profile?.keys && profile.keyTag) {
      await this.host.cloud?.running?.catch(() => {});
      this.useAccount(await store.update(session.user, previous => ({...previous!, session}), true));
      this.host.render(); void this.host.sync(); return;
    }
    const proposed = crypto.getRandomValues(new Uint8Array(32));
    const answer = await api.accountKey(session.access, L.b64(proposed));
    const master = L.un64(answer?.key);
    if (master.length !== 32) throw Error('Não foi possível abrir os dados da conta.');
    const keys = await vaultKeys(master);
    const next = await store.update(session.user, old => ({
      user: session.user, session, keys, keyTag: answer.key,
      state: old?.keyTag === answer.key ? old.state : emptyCloudState(),
      legacy: old?.keyTag ? old.legacy : old?.keys ? {keys: old.keys, state: old.state} : null
    }), true);
    this.useAccount(next);
    if (next.legacy?.state && this.host.cloud) {
      const legacyRows = cloudRows(next.legacy.state);
      if (Object.keys(legacyRows).length) await this.host.cloud.replaceRows({}, legacyRows);
      await this.host.cloud.update(profile => { profile.legacy = null; });
    }
    this.host.render(); void this.host.sync();
  }

  private async startMfa(session: Session) {
    const api = this.host.cloudAPI;
    if (!api) throw Error('Não foi possível abrir a conta.');
    const factors = await api.factors(session.access);
    let factor = factors.find(item => item.factor_type === 'totp' && item.status === 'verified');
    const setup = factor ? null : await api.enrollTotp(session.access);
    const factorId = factor?.id || setup?.id;
    if (!factorId) throw Error('Não foi possível preparar o Authenticator.');
    this.accountModal(setup ? 'Configurar Authenticator' : 'Código do Authenticator', <>
      {setup ? <>
        <p>Escaneie o QR code no aplicativo Authenticator. Se preferir, digite a chave abaixo.</p>
        <img className="totp-qr" alt="QR code do Authenticator" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(setup.totp.qr_code)}/>
        <p className="totp-secret">Chave: <strong>{setup.totp.secret}</strong></p>
      </> : <p>Digite o código de 6 dígitos exibido no seu Authenticator.</p>}
      <Field name="code" label="Código de 6 dígitos" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code"/>
    </>, async form => {
      const challenge = await api.challengeTotp(session.access, factorId);
      const verified = await api.verifyTotp(session.access, factorId, challenge.id, formText(form, 'code').trim());
      await this.openAccount(cloudSession({user: {id: session.user, email: session.email}, ...verified}));
    }, setup ? 'Ativar e entrar' : 'Entrar');
    return false;
  }

  private recoveryModal(initialEmail = '', initialProof: RecoveryProof | null = null) {
    const api = this.host.cloudAPI;
    if (!api) return;
    let email = initialEmail.trim();
    let proof = initialProof;
    const stepTwo = (sent = false) => {
      this.accountModal('Escolha uma nova senha', <>
        <p className="account-step">Etapa 2 de 2 · Redefinir senha</p>
        <p>{sent ? 'Se este e-mail estiver cadastrado, uma mensagem foi enviada para ' : 'Use a mensagem de '}
          <strong>{email}</strong>. {initialProof ? 'Link verificado. Escolha sua nova senha.' :
            'Digite o código recebido ou cole o endereço original do link antes de abri-lo.'}</p>
        {!initialProof && emailCode(() => { proof = null; })}
        {passwordField(true)}
        <Field name="confirmation" label="Confirme a nova senha" type="password" required minLength={8} autoComplete="new-password"/>
        {!initialProof && <button type="button" className="account-link" onClick={() => { proof = null; stepOne(); }}>Voltar para o e-mail</button>}
      </>, async form => {
        const password = formText(form, 'password');
        if (password !== formText(form, 'confirmation')) throw Error('As senhas precisam ser iguais.');
        if (!proof) {
          const verified = await api.verifyRecovery(email, formText(form, 'code').trim());
          if (!verified.access_token) throw Error('Verifique o e-mail de recuperação novamente.');
          proof = {access_token: verified.access_token};
        }
        await api.updatePassword(password, proof);
        proof = null;
        this.host.cloudMessage = 'Senha redefinida. Entre com a nova senha.';
        this.host.render();
      }, 'Salvar nova senha');
    };
    const stepOne = () => {
      this.accountModal('Recuperar senha', <>
        <p className="account-step">Etapa 1 de 2 · Solicitar e-mail</p>
        <p>Informe o e-mail da conta. Você receberá uma mensagem para escolher uma nova senha.</p>
        <Field name="email" label="E-mail da conta" type="email" defaultValue={email} required autoComplete="email"/>
        <button type="button" className="account-link" onClick={event => {
          const input = event.currentTarget.form?.elements.namedItem('email') as HTMLInputElement | null;
          if (!input?.reportValidity()) return;
          email = input.value.trim(); stepTwo();
        }}>Já tenho o e-mail de recuperação</button>
      </>, async form => {
        email = formText(form, 'email').trim();
        await api.recover(email);
        stepTwo(true);
        return false;
      }, 'Enviar e-mail');
    };
    if (initialProof) stepTwo();
    else stepOne();
  }

  private accountModal(title: string, fields: ReactNode, submit: Submit, label: string) {
    this.host.modal(title, fields, async form => {
      this.host.submittingAccount = true;
      this.host.render();
      try { return await submit(form); }
      finally { this.host.submittingAccount = false; this.host.render(); }
    }, label);
  }

  async accountAction(action: string, id: string) {
    const api = this.host.cloudAPI;
    if (!api || !this.host.cloudStore || this.host.modalState) return;
    if (action === 'accountLogin') {
      this.accountModal('Entrar na conta', <>{emailField()}{passwordField()}
        <button type="button" className="account-link" onClick={async event => {
          const email = (event.currentTarget.form?.elements.namedItem('email') as HTMLInputElement | null)?.value ?? '';
          if (!this.host.submittingAccount) { await this.host.closeEditor(); this.recoveryModal(email); }
        }}>Esqueci minha senha</button>
      </>, async form => this.startMfa(cloudSession(await api.signIn(formText(form, 'email').trim(), formText(form, 'password')))), 'Entrar');
    } else if (action === 'accountSignup') {
      this.accountModal('Criar conta', <>{emailField()}{passwordField(true)}</>, async form => {
        await api.signUp(formText(form, 'email').trim(), formText(form, 'password'));
        this.host.cloudMessage = 'Se a conta for nova, abra o e-mail de confirmação e toque em “Confirm email address”. Se já confirmou a conta, nenhum novo e-mail será enviado: toque em Entrar e use a senha do primeiro cadastro.';
        this.host.render();
      }, 'Criar conta');
    } else if (action === 'accountConfirm') {
      this.accountModal('Confirmar e-mail', <>{emailField()}{emailCode()}</>, async form =>
        this.startMfa(cloudSession(await api.confirm(formText(form, 'email').trim(), formText(form, 'code').trim()))), 'Confirmar');
    } else if (action === 'accountRecover') {
      this.recoveryModal();
    } else if (action === 'accountCopy' && this.host.cloud) {
      const account = this.host.cloud;
      await account.synchronize();
      if (this.host.cloud !== account || !account.state.caughtUp) throw Error('Aguarde a sincronização da conta.');
      const local = loadState().rows;
      const added: L.Ledger = Object.create(null);
      for (const [key, entry] of Object.entries(local)) {
        const id = await cloudRecordID(account.keys, key);
        if (!account.state.heads[id] && !account.state.queue.some(op => op.record === id)) added[key] = entry;
      }
      await account.replaceRows(account.rows, {...account.rows, ...added});
      this.host.cloudMessage = 'Registros locais novos preparados para sincronização: ' + Object.keys(added).length + '.';
      this.host.render(); void this.host.sync();
    } else if (action === 'accountKeepRemote' || action === 'accountKeepLocal') {
      await this.host.cloud?.resolve(id, action === 'accountKeepLocal'); void this.host.sync();
    } else if (action === 'accountLogout' && this.host.cloud) {
      const account = this.host.cloud;
      const token = account.profile.session?.access;
      await account.stop();
      this.host.cloud = null;
      this.host.cloudMessage = '';
      this.host.restoreLocalData();
      this.host.status('Somente neste aparelho');
      if (token) await api.signOut(token).catch(() => {});
    }
  }
}
