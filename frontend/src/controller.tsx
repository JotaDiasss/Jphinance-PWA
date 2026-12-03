import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { CloudAPI } from './services/cloud-api.js';
import { cloudConfig } from './services/cloud-config.js';
import type { CloudStore } from './services/cloud-store.js';
import type { CloudSync } from './services/cloud-sync.js';
import { readCents as cents } from './ui/money-input.js';
import * as L from './domain/ledger.js';
import { loadState, saveLedger, savePair } from './services/storage.js';
import * as C from './services/crypto.js';
import { decodeBackup, encodeBackup, maxBackupBytes, mergeBackup, minimumBackupPasswordLength, planBackup } from './services/backup.js';
import { Field, MoneyField, SelectField, formText } from './ui/forms.js';
import { desktopPages, groupOf, pages, type Page, type ThemeOption } from './ui/screens.js';
import { isDesktopLayout } from './ui/layout.js';
import { AccountController } from './account-controller.js';

const today = () => new Date();
const current = () => L.month(today());
const themeKey = 'jphinance-theme';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir.';
const pageLookup: Page[] = ['home', 'agenda', 'monthly', 'savings', 'goal', 'settings'];
const isPage = (id: string): id is Page => pageLookup.includes(id as Page);

export const themeOptions: readonly ThemeOption[] = [
  ['light', 'Esmeralda claro', '#006b3c', '#ffffff'],
  ['dark', 'Esmeralda escuro', '#a1efc7', '#101112'],
  ['terracotta-light', 'Terracota claro', '#b85c38', '#faf6f0'],
  ['terracotta-dark', 'Terracota escuro', '#e08a55', '#171412'],
  ['amethyst-light', 'Ametista claro', '#6843a6', '#f8f6fc'],
  ['amethyst-dark', 'Ametista escuro', '#b99af2', '#17131f'],
  ['petrol-ice', 'Azul petróleo claro', '#17646c', '#eef5f4'],
  ['petrol-dark', 'Azul petróleo escuro', '#83d0cd', '#111c20']
];

type Submit = (form: FormData) => unknown | Promise<unknown>;
type ModalState = {
  id: number;
  title: string;
  fields: ReactNode;
  submit: Submit;
  submitLabel: string;
  hideSubmit: boolean;
  cancelLabel: string;
};
export class Controller {
  rows: L.Ledger = {};
  pair: ReturnType<typeof loadState>['pair'] = null;
  device = L.uuid();
  active: Page = 'home';
  selected = current();
  day: number | null = null;
  theme = 'light';
  backupMessage = '';
  cloudMessage = '';
  statusText = 'Somente neste aparelho';
  cloudAPI = cloudConfig && !location.hostname.endsWith('.github.io') ? new CloudAPI(cloudConfig) : null;
  cloudLoading = !!this.cloudAPI;
  cloudStore: CloudStore | null = null;
  cloud: CloudSync | null = null;
  modalState: ModalState | null = null;
  modalError = '';
  submitting = false;
  submittingAccount = false;
  closingEditor = false;
  private modalSequence = 0;
  private blocked = false;
  private busy = false;
  private pending = false;
  private pairing = false;
  private lastSection: Record<'agenda' | 'savings', Page> = {agenda: 'agenda', savings: 'savings'};
  private pageMotion: Animation | null = null;
  private queuedPage: Page | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  private savedScroll = 0;
  private backupURL: string | null = null;
  private account = new AccountController(this);

  constructor() {
    try {
      const saved = localStorage.getItem(themeKey);
      if (saved) this.setTheme(saved);
      else this.setTheme('light');
    } catch {
      this.setTheme('light');
    }
    this.restoreLocalData();
  }
  restoreLocalData() {
    try { Object.assign(this, loadState()); this.blocked = false; }
    catch { this.rows = {}; this.blocked = true; this.statusText = 'Erro ao abrir dados locais'; }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.version;
  render = () => {
    this.version++;
    for (const listener of this.listeners) listener();
  };

  start() {
    const handleVisibility = () => { if (!document.hidden) void this.sync(); };
    const handleOnline = () => { void this.sync(); };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    const interval = window.setInterval(handleOnline, 60000);
    void this.account.restoreAccount();
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }

  private setTheme(value: string) {
    const chosen = themeOptions.find(([id]) => id === value) ?? themeOptions[0];
    this.theme = chosen[0];
    document.documentElement.dataset.theme = this.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', chosen[3]);
    try { localStorage.setItem(themeKey, this.theme); } catch {}
  }

  status(message: string) { this.statusText = message; this.render(); }

  private async persist(next: L.Ledger, goalDelta?: number) {
    if (this.cloudLoading) throw Error('Aguarde a abertura da conta.');
    if (this.cloud) {
      await this.cloud.replaceRows(this.rows, next, goalDelta);
      return;
    }
    if (this.blocked) throw Error('Dados locais bloqueados.');
    saveLedger(next);
    this.rows = next;
  }

  private async set(id: string, value: L.LedgerValue, goalDelta?: number) {
    const clock = Object.values(this.rows).reduce((highest, entry) => Math.max(highest, entry.clock), 0);
    await this.persist({...this.rows, [id]: {clock: clock + 1, device: this.device, value}}, goalDelta);
    this.render();
    void this.sync();
  }

  async sync() {
    if (this.cloudLoading) return;
    if (this.cloud) {
      const account = this.cloud;
      if (account.running) return;
      this.status('Sincronizando…');
      try {
        await account.synchronize();
        if (this.cloud !== account) return;
        const conflicts = account.state.queue.filter(op => op.conflict).length;
        this.status(conflicts ? 'Alterações para revisar' : account.state.queue.length ? 'Sincronização pendente' : 'Sincronizado');
      } catch (error) {
        if (this.cloud === account) this.status(errorText(error) === 'Entre novamente na sua conta.'
          ? errorText(error) : 'Salvo no aparelho · sincronização pendente');
      }
      return;
    }
    if (!this.pair || this.blocked || this.pairing) return;
    if (this.busy) { this.pending = true; return; }
    this.busy = true;
    this.status('Sincronizando…');
    try {
      const {token, key} = await C.syncKeys(this.pair.secret);
      let tries = 0;
      do {
        this.pending = false;
        const remote = await C.request(this.pair.origin, {token, op: 'get'});
        if (!Number.isSafeInteger(remote.rev)) throw Error('Revisão inválida');
        const other = await C.open(remote.blob, key);
        if (this.cloud) return;
        const combined = this.pair.keepLocal ? L.mergeOnRelink(this.rows, other, this.device) : L.merge(this.rows, other);
        saveLedger(combined);
        this.rows = combined;
        this.render();
        if (Object.keys(combined).length !== Object.keys(other).length ||
            Object.keys(combined).some(id => combined[id].clock !== other[id]?.clock || combined[id].device !== other[id]?.device)) {
          const packet = await C.seal(combined, key);
          if (this.cloud) return;
          const reply = await C.request(this.pair.origin, {token, op: 'put', rev: remote.rev, blob: packet});
          if (reply.conflict) this.pending = true;
          else if (reply.rev !== remote.rev + 1) throw Error('Revisão inválida');
        }
        if (this.pair.keepLocal && !this.pending && !this.cloud) {
          const {keepLocal, ...verified} = this.pair;
          savePair(verified);
          this.pair = verified;
        }
      } while (!this.cloud && this.pending && ++tries < 5);
      if (!this.cloud) this.status(this.pending ? 'Sincronização pendente' : 'Sincronizado');
    } catch {
      if (!this.cloud) this.status('Salvo localmente · sync pendente');
    } finally {
      this.busy = false;
    }
  }

  modal(title: string, fields: ReactNode, submit: Submit, submitLabel = 'Salvar', hideSubmit = false) {
    this.modalState = {id: ++this.modalSequence, title, fields, submit, submitLabel, hideSubmit,
      cancelLabel: hideSubmit ? 'Fechar' : 'Cancelar'};
    this.modalError = '';
    this.submitting = false;
    this.render();
  }

  modalShown(dialog: HTMLDialogElement) {
    if (!dialog.open) {
      this.savedScroll = window.scrollY;
      document.body.style.top = '-' + this.savedScroll + 'px';
      document.body.classList.add('modal-open');
      dialog.showModal();
    }
    dialog.scrollTop = 0;
  }

  async closeEditor() {
    const dialog = document.getElementById('editor') as HTMLDialogElement | null;
    if (!dialog?.open || this.closingEditor || this.submittingAccount) return;
    this.closingEditor = true;
    try {
      if (!reducedMotion()) await dialog.animate(
        [{transform: 'translateY(0)', opacity: 1}, {transform: 'translateY(48px)', opacity: 0}],
        {duration: 240, easing: 'cubic-bezier(.4,0,1,1)'}).finished;
    } finally {
      dialog.close();
      this.modalState = null;
      this.closingEditor = false;
      this.submitting = false;
      document.body.classList.remove('modal-open');
      document.body.style.top = '';
      window.scrollTo(0, this.savedScroll);
      if (this.backupURL) {
        const url = this.backupURL;
        this.backupURL = null;
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      this.render();
    }
  }

  async submit(form: FormData) {
    const modal = this.modalState;
    if (!modal || this.submitting || modal.hideSubmit || this.closingEditor) return;
    this.modalError = '';
    this.submitting = true;
    this.render();
    try {
      const result = await modal.submit(form);
      if (result !== false && modal === this.modalState) await this.closeEditor();
    } catch (error) {
      if (modal === this.modalState) this.modalError = errorText(error);
    } finally {
      if (modal === this.modalState) this.submitting = false;
      this.render();
    }
  }

  private async changePage(id: Page) {
    if (this.pageMotion) { this.queuedPage = id; return; }
    if (this.active === id) return;
    const wide = isDesktopLayout();
    const group = groupOf(id), previous = groupOf(this.active);
    if (group === 'agenda' || group === 'savings') this.lastSection[group] = id;
    if (!wide && group === previous) {
      this.active = id;
      flushSync(this.render);
      const picker = document.querySelector<HTMLElement>('.section-picker');
      picker?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({preventScroll: true});
      if (!reducedMotion()) {
        const direction = id === 'agenda' || id === 'savings' ? -1 : 1;
        document.querySelector('.section-content')?.animate([
          {opacity: 0, transform: 'translateX(' + direction * 12 + 'px)'},
          {opacity: 1, transform: 'none'}
        ], {duration: 200, easing: 'ease-out'});
        picker?.animate([{'--section': direction > 0 ? '0' : '1'}, {'--section': direction > 0 ? '1' : '0'}],
          {duration: 200, easing: 'ease-out'});
      }
      return;
    }
    const order: ReadonlyArray<readonly [Page, string]> = wide ? desktopPages : pages;
    const destination = wide ? id : group;
    const origin = wide ? this.active : previous;
    const direction = order.findIndex(([key]) => key === destination) >
      order.findIndex(([key]) => key === origin) ? 1 : -1;
    const screen = document.getElementById(!wide && window.scrollY > 0 ? 'page-content' : 'screen');
    if (!screen || reducedMotion()) {
      this.active = id;
      flushSync(this.render);
      window.scrollTo(0, 0);
      return;
    }
    // Clone the already-rendered React screen only for the inert outgoing animation.
    const rect = screen.getBoundingClientRect();
    const layer = document.createElement('div');
    layer.className = 'page-transition-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.inert = true;
    const outgoing = screen.cloneNode(true) as HTMLElement;
    outgoing.removeAttribute('id');
    outgoing.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    outgoing.className = 'page-outgoing';
    const boundary = wide ? document.getElementById('page-content')?.getBoundingClientRect().left ?? 0 : 0;
    if (wide) layer.style.left = boundary + 'px';
    Object.assign(outgoing.style, {position: 'absolute', top: rect.top + 'px', left: rect.left - boundary + 'px', width: rect.width + 'px', margin: '0'});
    layer.append(outgoing);
    document.body.append(layer);
    this.active = id;
    flushSync(this.render);
    window.scrollTo({top: 0, behavior: 'instant'});
    const distance = document.documentElement.clientWidth - boundary;
    const timing: KeyframeAnimationOptions = {duration: 200, easing: 'linear', fill: 'both'};
    screen.classList.add('page-moving');
    const incoming = screen.animate([{transform: 'translate3d(' + direction * distance + 'px,0,0)'}, {transform: 'translate3d(0,0,0)'}], timing);
    const leaving = outgoing.animate([{transform: 'translate3d(0,0,0)'}, {transform: 'translate3d(' + -direction * distance + 'px,0,0)'}], timing);
    this.pageMotion = incoming;
    try { await Promise.all([incoming.finished, leaving.finished]); } catch {} finally {
      incoming.cancel();
      leaving.cancel();
      layer.remove();
      screen.classList.remove('page-moving');
      this.pageMotion = null;
      const next = this.queuedPage;
      this.queuedPage = null;
      if (next && next !== this.active) void this.changePage(next);
    }
  }

  private editExpense(id: string, recurring = false) {
    const root = L.value(this.rows[id], 'expense');
    const firstRate = root?.monthlyRates?.[0];
    const rateMonth = Math.max(current(), firstRate?.start || 0);
    const expense = root && (L.occurrence(root, rateMonth) || root);
    recurring ||= !!firstRate;
    const initialDate = expense ? L.fromSwift(expense.date) : this.day && this.active === 'agenda'
      ? L.date(this.selected, this.day) : today();
    this.modal(root ? 'Editar gasto' : recurring ? 'Nova cobrança' : 'Novo gasto', <>
      <Field name="title" label="Nome" defaultValue={expense?.title || ''} required maxLength={120}/>
      <MoneyField name="amount" label="Valor (R$)" cents={expense?.cents || 0}/>
      <SelectField name="category" label="Categoria" defaultValue={expense?.category}>
        {L.categories.map(category => <option key={category}>{category}</option>)}
      </SelectField>
      <Field name="date" label={recurring ? 'Início da cobrança' : 'Data'} type="date" defaultValue={L.iso(initialDate)} required/>
      {recurring
        ? <Field name="due" label="Dia da cobrança" type="number" defaultValue={expense?.day || initialDate.getDate()} min={1} max={31} required />
        : <label><input type="checkbox" name="fixed"/>Fixo</label>}
    </>, form => {
      const title = formText(form, 'title').trim();
      const value = cents(formText(form, 'amount'));
      const date = L.parseDate(formText(form, 'date'));
      const category = formText(form, 'category') as L.Category;
      if (!title || value <= 0 || !Number.isFinite(date.getTime())) throw Error('Preencha os dados do gasto.');
      const monthly = recurring || form.has('fixed');
      const key = id || L.uuid();
      let next: L.Expense = {...root, id: key, title, cents: value, category, date: L.swift(date),
        fixed: monthly || !!root?.fixed, civilDay: L.stamp(date)};
      if (monthly) {
        const start = firstRate ? rateMonth : L.month(date);
        const due = recurring ? Number(formText(form, 'due')) : date.getDate();
        const rate = {start, title, cents: value, day: due, category};
        const rates = (root?.monthlyRates || []).filter(item => item.start !== start);
        next = {...(firstRate && root ? root : next), monthlyRates: [...rates, rate].sort((a, b) => a.start - b.start)};
      }
      return this.set(key, L.content('expense', next));
    });
  }

  private moveGoalMoney(withdraw: boolean) {
    const goal = L.value(this.rows.goal, 'goal');
    if (!goal) throw Error('Esta meta não existe mais.');
    this.modal(withdraw ? 'Retirar da meta' : 'Guardar na meta', <>
      <MoneyField name="amount" label="Valor (R$)"/>
      <p>Saldo na meta: {L.money(goal.saved)}</p>
    </>, form => {
      const current = L.value(this.rows.goal, 'goal');
      if (!current) throw Error('Esta meta não existe mais.');
      const saved = L.balanceAfterMovement(current.saved, cents(formText(form, 'amount')), withdraw);
      return this.set('goal', L.content('goal', {...current, saved}), saved - current.saved);
    });
  }

  private moveBoxMoney(id: string, withdraw: boolean) {
    const title = withdraw ? 'Retirar da caixinha' : id ? 'Guardar na caixinha' : 'Nova caixinha';
    this.modal(title, <>
      {id ? <p>{id} · Saldo: {L.money(L.sum(L.deposits(this.rows).filter(item => item.box === id)))}</p>
        : <Field name="box" label="Nome da caixinha" required maxLength={64}/>}
      <MoneyField name="amount" label="Valor (R$)"/>
      <Field name="date" label="Data" type="date" defaultValue={L.iso(today())} required/>
    </>, form => {
      const name = id || formText(form, 'box').trim().normalize('NFC');
      const items = L.deposits(this.rows);
      if (!name) throw Error('Informe um nome para a caixinha.');
      if (id && !items.some(item => item.box === id)) throw Error('Esta caixinha não existe mais.');
      if (!id && items.some(item => item.box.toLocaleLowerCase('pt-BR') === name.toLocaleLowerCase('pt-BR')))
        throw Error('Já existe uma caixinha com esse nome.');
      const amount = cents(formText(form, 'amount'));
      L.balanceAfterMovement(L.sum(items.filter(item => item.box === name)), amount, withdraw);
      const day = L.parseDate(formText(form, 'date'));
      if (!Number.isFinite(day.getTime())) throw Error('Informe uma data válida.');
      return this.set(L.depositKey(name, day), L.content('budget', withdraw ? -amount : amount));
    });
  }

  private editGoal() {
    const goal = L.value(this.rows.goal, 'goal');
    this.modal('Minha meta', <>
      <Field name="title" label="Objetivo" defaultValue={goal?.title || ''} required/>
      <MoneyField name="target" label="Valor alvo" cents={goal?.target || 0}/>
      {!goal && <MoneyField name="saved" label="Já guardado"/>}
      <Field name="deadline" label="Prazo" type="date" defaultValue={L.iso(goal ? L.fromSwift(goal.deadline) : today())} required/>
      <Field name="notes" label="Observações" defaultValue={goal?.notes || ''}/>
    </>, form => {
      const target = cents(formText(form, 'target'));
      const title = formText(form, 'title').trim();
      if (!target || !title) throw Error('Informe um objetivo e valor.');
      return this.set('goal', L.content('goal', {title, target,
        saved: goal ? L.value(this.rows.goal, 'goal')?.saved ?? goal.saved : cents(formText(form, 'saved')),
        deadline: L.swift(L.parseDate(formText(form, 'deadline'))), notes: formText(form, 'notes')}));
    });
  }

  act = (action: string, id = '') => {
    void this.action(action, id).catch(error => window.alert(errorText(error)));
  };

  private async action(action: string, id: string) {
    switch (action) {
      case 'theme':
        this.setTheme(id);
        flushSync(this.render);
        document.querySelector<HTMLButtonElement>('#screen .theme-options [aria-pressed="true"]')?.focus({preventScroll: true});
        break;
      case 'group':
        if (id === 'agenda' || id === 'savings') await this.changePage(this.lastSection[id]);
        else if (isPage(id)) await this.changePage(id);
        break;
      case 'page':
        if (isPage(id)) await this.changePage(id);
        break;
      case 'month':
        this.selected = L.shift(this.selected, Number(id)); this.day = null; this.render(); break;
      case 'day':
        this.day = id ? Number(id) : null; this.render(); break;
      case 'expense':
      case 'recurring':
        this.editExpense(id, action === 'recurring'); break;
      case 'budget':
        this.modal('Orçamento mensal', <MoneyField name="amount" label="Orçamento (R$)" cents={L.value(this.rows.budget, 'budget') || 0}/>,
          form => this.set('budget', L.content('budget', cents(formText(form, 'amount')))));
        break;
      case 'addGoal':
      case 'withdrawGoal':
        this.moveGoalMoney(action === 'withdrawGoal'); break;
      case 'goal':
      case 'editGoal':
        this.editGoal(); break;
      case 'rename':
        this.modal('Renomear caixinha', <Field name="name" label="Novo nome" defaultValue={id} required maxLength={64}/>, async form => {
          await this.persist(L.renameBox(this.rows, id, formText(form, 'name'), this.device));
          this.render(); void this.sync();
        }); break;
      case 'deposit':
      case 'withdraw':
        this.moveBoxMoney(id, action === 'withdraw'); break;
      case 'deleteBox':
        if (!confirm('Excluir a caixinha “' + id + '” e todo o seu histórico?')) return;
        await this.persist(L.deleteBox(this.rows, id, this.device)); this.render(); void this.sync(); break;
      case 'delete': {
        if (!confirm('Excluir este registro?')) return;
        const expense = L.value(this.rows[id], 'expense');
        await this.set(id, expense?.monthlyRates?.length ? L.content('expense', {...expense,
          endsBefore: Math.min(expense.endsBefore || Infinity, current())}) : L.content('deleted'));
        break;
      }
      case 'sync': await this.sync(); break;
      case 'pair': this.editPair(); break;
      case 'exportBackup': this.editExportBackup(); break;
      case 'importBackup': this.editImportBackup(); break;
      default: if (action.startsWith('account')) await this.account.accountAction(action, id);
    }
  }

  private editExportBackup() {
    const prepare: Submit = async form => {
      if (this.blocked && !this.cloud) throw Error('Não foi possível acessar os dados locais.');
      const password = formText(form, 'password').normalize('NFC');
      if (Array.from(password).length < minimumBackupPasswordLength) throw Error('Use pelo menos 8 caracteres.');
      if (password !== formText(form, 'confirmation').normalize('NFC')) throw Error('As senhas precisam ser iguais.');
      const json = await encodeBackup(this.rows, password);
      if (this.modalState?.submit !== prepare || this.closingEditor) return false;
      const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
      this.backupURL = url;
      this.modal('Exportar backup', <div className="actions"><a autoFocus href={url}
        download={'Jphinance-backup-' + L.stamp(today()) + '.json'}>Baixar backup</a></div>, () => false, 'Salvar', true);
      return false;
    };
    this.modal('Exportar backup', <>
      <p>Crie uma senha de pelo menos 8 caracteres e guarde-a para restaurar o backup.</p>
      <Field name="password" label="Senha do backup" type="password" required autoComplete="new-password"/>
      <Field name="confirmation" label="Confirme a senha" type="password" required autoComplete="new-password"/>
    </>, prepare, 'Preparar backup');
  }

  private editImportBackup() {
    const readBackup: Submit = async form => {
      if (this.blocked && !this.cloud) throw Error('Não foi possível acessar os dados locais.');
      const file = form.get('backup');
      if (!(file instanceof File)) throw Error('Escolha o arquivo de backup.');
      if (file.size > maxBackupBytes) throw Error('O backup excede o limite de 32 MB.');
      const backup = await decodeBackup(await file.text(), formText(form, 'password'));
      if (this.modalState?.submit !== readBackup || this.closingEditor) return false;
      this.previewBackup(backup, planBackup(this.rows, backup));
      return false;
    };
    this.modal('Importar backup', <>
      <Field name="backup" label="Arquivo de backup" type="file" accept=".json,application/json" required/>
      <Field name="password" label="Senha do backup" type="password" required autoComplete="off"/>
    </>, readBackup, 'Ver prévia');
  }

  private previewBackup(backup: Awaited<ReturnType<typeof decodeBackup>>, plan: ReturnType<typeof planBackup>) {
    const {additions, conflicts, unchanged} = plan;
    const empty = !additions.length && !conflicts.length;
    this.modal('Importar backup', <>
      <p>Novos: {additions.length} · Iguais: {unchanged} · Conflitos: {conflicts.length}</p>
      {!!conflicts.length && <>
        <SelectField name="conflicts" label="Registros em conflito">
          <option value="keep">Manter os dados atuais</option><option value="backup">Usar a versão do arquivo</option>
        </SelectField>
        <p>Usar a versão do arquivo pode excluir ou restaurar registros em conflito.</p>
      </>}
      {empty && <p>Nenhum registro será alterado.</p>}
    </>, async form => {
      const current = planBackup(this.rows, backup);
      if (JSON.stringify(current) !== JSON.stringify(plan)) {
        this.previewBackup(backup, current);
        this.modalError = 'Os dados locais mudaram. Confira a prévia atualizada antes de importar.';
        this.render();
        return false;
      }
      const result = mergeBackup(this.rows, backup, plan, form.get('conflicts') === 'backup', this.device);
      if (result.count) await this.persist(result.rows);
      this.backupMessage = result.count ? 'Importação concluída. Registros alterados: ' + result.count + '.' : 'Nenhum registro foi alterado.';
      this.render();
      if (result.count) void this.sync();
    }, 'Importar dados', empty);
  }

  private editPair() {
    this.modal(this.pair ? 'Alterar link de sincronização' : 'Conectar aparelhos', <>
      {this.pair && <p>Ao salvar, seus registros locais serão sincronizados com o cofre do novo link.</p>}
      <Field name="link" label="Link privado" type="password" required autoComplete="off" autoCapitalize="off" spellCheck={false}/>
    </>, async form => {
      if (this.blocked) throw Error('Não foi possível abrir os dados locais.');
      if (this.busy || this.pairing) throw Error('Aguarde a sincronização atual e tente novamente.');
      const next = C.parseLink(formText(form, 'link'));
      const modal = this.modalState;
      this.pairing = true;
      try {
        const {token, key} = await C.syncKeys(next.secret);
        const reply = await C.request(next.origin, {token, op: 'get'});
        if (!Number.isSafeInteger(reply.rev) || reply.rev < 0 || (reply.rev > 0 && !reply.blob)) throw Error('Servidor incompatível.');
        await C.open(reply.blob, key);
        if (modal !== this.modalState || this.closingEditor) return;
        if (this.pair && (this.pair.origin !== next.origin || this.pair.secret !== next.secret)) next.keepLocal = true;
        else if (this.pair?.keepLocal) next.keepLocal = true;
        savePair(next);
        this.pair = next;
      } catch (error) {
        if (error instanceof TypeError) throw Error('Não foi possível acessar o servidor. Confira o link e a conexão.');
        throw error;
      } finally { this.pairing = false; }
      this.render(); void this.sync();
    });
  }

}
