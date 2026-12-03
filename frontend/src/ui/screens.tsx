import { Fragment, useLayoutEffect, useRef } from 'react';
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import * as L from '../domain/ledger.js';
import type { Deposit, Expense, Goal, Ledger, LedgerValue } from '../domain/ledger.js';
import type { Pair } from '../services/storage.js';

export type Page = 'home' | 'agenda' | 'monthly' | 'goal' | 'savings' | 'settings';
export type Action = (action: string, arg?: string) => void;
export type ThemeOption = readonly [id: string, label: string, accent: string, background: string];
type Group = 'home' | 'agenda' | 'savings' | 'settings';

export const pages: ReadonlyArray<readonly [Group, string]> = [
  ['home', 'Resumo'], ['agenda', 'Gastos'], ['savings', 'Reservas'], ['settings', 'Ajustes']
];
export const desktopPages: ReadonlyArray<readonly [Page, string]> = [
  ['home', 'Resumo'], ['agenda', 'Agenda'], ['monthly', 'Fixos'],
  ['goal', 'Metas'], ['savings', 'Caixinhas'], ['settings', 'Ajustes']
];
export const sections: Partial<Record<Group, ReadonlyArray<readonly [Page, string]>>> = {
  agenda: [['agenda', 'Agenda'], ['monthly', 'Fixos']],
  savings: [['savings', 'Caixinhas'], ['goal', 'Metas']]
};
export const groupOf = (page: Page): Group => page === 'monthly' ? 'agenda' : page === 'goal' ? 'savings' : page;

const paths: Record<string, string> = {
  home: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  agenda: 'M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  monthly: 'M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5',
  goal: 'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 9-9m-5 0h5v5',
  savings: 'm3 7 9-4 9 4-9 4Zm0 0v10l9 4 9-4V7M12 11v10',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  edit: 'm16 3 5 5-12 12-6 1 1-6Zm-2 2 5 5',
  delete: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  sync: 'M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5',
  pair: 'm10 13 4-4m-6 6-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m0 2 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',
  budget: 'M3 7h18v13H3V5a2 2 0 0 1 2-2h13v4m3 5h-6v4h6'
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name] ?? paths.plus} />
    </svg>
  );
}

const actionIcons: Record<string, string> = {
  recurring: 'plus', deposit: 'plus', withdraw: 'minus', addGoal: 'plus',
  withdrawGoal: 'minus', deleteBox: 'delete', editGoal: 'edit', rename: 'edit',
  delete: 'delete', goal: 'goal', budget: 'budget', sync: 'sync', pair: 'pair'
};

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: string | number;
  action: string;
  arg?: string | number;
  onAction?: Action;
}

export function Button({ label, action, arg = '', className = '', onAction, onClick, ...props }: ButtonProps) {
  const name = action === 'month'
    ? Number(arg) < 0 ? 'left' : 'right'
    : action === 'expense' ? arg ? 'edit' : 'plus' : actionIcons[action];
  const ariaLabel = action === 'month' ? Number(arg) < 0 ? 'Mês anterior' : 'Próximo mês' : undefined;
  return (
    <button
      type="button" className={className} data-action={action} data-arg={arg}
      aria-label={ariaLabel}
      onClick={onClick ?? (onAction ? () => onAction(action, String(arg)) : undefined)}
      {...props}
    >
      {name && <Icon name={name} />}
      {action !== 'month' && <span>{String(label).replace(/^\+\s*/, '')}</span>}
    </button>
  );
}

export function Card({ title, children, className = '' }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function Amount({ cents }: { cents: number }) {
  return <div className={`amount ${cents < 0 ? 'negative' : 'mint'}`}>{L.money(cents)}</div>;
}

export function MoneyRow({ label, cents }: { label: string; cents: number }) {
  return <div className="row entry"><span>{label}</span><strong>{L.money(cents)}</strong></div>;
}

export function Nav({ active, onAction }: { active: Page; onAction: Action }) {
  const group = groupOf(active);
  const navRef = useRef<HTMLElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const align = () => {
      const tab = navRef.current?.querySelector<HTMLButtonElement>('[aria-current="page"]');
      const indicator = indicatorRef.current;
      if (!tab || !indicator) return;
      indicator.style.width = `${tab.offsetWidth}px`;
      indicator.style.transform = `translate3d(${tab.offsetLeft - indicator.offsetLeft}px,0,0)`;
    };
    align();
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, [group]);
  return (
    <nav id="nav" aria-label="Navegação" ref={navRef}>
      <div className="nav-indicator" ref={indicatorRef}
        style={{ '--tab': pages.findIndex(([id]) => id === group) } as CSSProperties} />
      {pages.map(([id, label]) => (
        <button key={id} type="button" className={group === id ? 'active' : ''}
          data-action="group" data-arg={id} aria-current={group === id ? 'page' : undefined}
          onClick={() => onAction('group', id)}>
          <Icon name={id} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

export function DesktopNav({ active, onAction }: { active: Page; onAction: Action }) {
  return (
    <nav id="nav" className="desktop-nav" aria-label="Navegação">
      {desktopPages.map(([id, label]) => (
        <button key={id} type="button" className={active === id ? 'active' : ''}
          data-action="page" data-arg={id} aria-current={active === id ? 'page' : undefined}
          onClick={() => onAction('page', id)}>
          <Icon name={id} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

function SectionPicker({ active, group, onAction }: { active: Page; group: Group; onAction: Action }) {
  const tabs = sections[group];
  if (!tabs) return null;
  return (
    <div className="section-picker" role="group"
      aria-label={group === 'agenda' ? 'Gastos' : 'Reservas'}
      style={{ '--section': tabs.findIndex(([id]) => id === active) } as CSSProperties}>
      {tabs.map(([id, label]) => (
        <button key={id} type="button" data-action="page" data-arg={id}
          aria-pressed={active === id} onClick={() => onAction('page', id)}>{label}</button>
      ))}
    </div>
  );
}

function ExpenseRow({ expense, onAction }: { expense: Expense; onAction: Action }) {
  return (
    <div className="expense-entry entry">
      <div className="expense-info">
        <strong title={expense.title}>{expense.title}</strong>
        <small>{expense.category ?? 'Outros'} · {L.fromSwift(expense.date).toLocaleDateString('pt-BR')}
          {expense.monthlyRates?.length ? ' · Mensal' : ''}</small>
      </div>
      <div className="expense-controls">
        <strong>{L.money(expense.cents)}</strong>
        <div className="expense-actions">
          <Button label="Editar" action="expense" arg={expense.id} onAction={onAction} />
          <Button label="Excluir" action="delete" arg={expense.id} className="danger" onAction={onAction} />
        </div>
      </div>
    </div>
  );
}

interface FinancialProps {
  expenses: Expense[];
  budget: number;
  spent: number;
  savings: Deposit[];
  onAction: Action;
}

function Home({ expenses, budget, spent, savings, onAction }: FinancialProps) {
  const totals = new Map<string, number>();
  for (const expense of expenses) {
    const category = expense.category ?? 'Outros';
    totals.set(category, (totals.get(category) ?? 0) + expense.cents);
  }
  const recent = expenses.filter(expense => L.stamp(L.fromSwift(expense.date)) <= L.stamp(new Date())).slice(0, 4);
  return (
    <>
      <Card title="Disponível neste mês" className="hero">
        <Amount cents={budget - spent} />
        <div className="row">
          <div><small>Orçamento</small><strong>{L.money(budget)}</strong></div>
          <div><small>Gastos</small><strong>{L.money(spent)}</strong></div>
        </div>
        <div className="actions">
          <Button label="+ Novo gasto" action="expense" className="primary" onAction={onAction} />
          <Button label="Orçamento" action="budget" onAction={onAction} />
        </div>
      </Card>
      <div className="grid dashboard-grid">
        <Card title="Por categoria">
          {totals.size ? [...totals].map(([category, cents]) => (
            <Fragment key={category}>
              <div className="row"><span>{category}</span><strong>{L.money(cents)}</strong></div>
              <div className="bar" style={{ width: `${100 * cents / Math.max(1, spent)}%` }} />
            </Fragment>
          )) : <p>Nenhum gasto neste mês.</p>}
        </Card>
        <Card title="Caixinhas">
          <Amount cents={L.sum(savings)} />
          <Button label="Abrir caixinhas" action="page" arg="savings" onAction={onAction} />
        </Card>
        <Card title="Últimos gastos" className="recent-expenses">
          {recent.length ? recent.map(expense => (
            <ExpenseRow key={expense.id} expense={expense} onAction={onAction} />
          )) : <p>Seus lançamentos aparecem aqui.</p>}
        </Card>
      </div>
    </>
  );
}

function Agenda({ rows, selected, day, onAction }: Pick<ScreenProps, 'rows' | 'selected' | 'day' | 'onAction'>) {
  const expenses = L.entries(rows, selected);
  const first = L.date(selected);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const filtered = day ? expenses.filter(expense => L.fromSwift(expense.date).getDate() === day) : expenses;
  return (
    <>
      <Card>
        <div className="row month">
          <Button label="‹" action="month" arg={-1} onAction={onAction} />
          <strong>{L.date(selected).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</strong>
          <Button label="›" action="month" arg={1} onAction={onAction} />
        </div>
        <div className="calendar">
          {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((text, index) => <small key={index}>{text}</small>)}
          {Array.from({ length: first.getDay() }, (_, index) => <span key={`blank-${index}`} />)}
          {Array.from({ length: days }, (_, index) => {
            const date = index + 1;
            const marked = expenses.some(expense => L.fromSwift(expense.date).getDate() === date);
            return <Button key={date} label={date} action="day" arg={date}
              className={`${day === date ? 'chosen ' : ''}${marked ? 'marked' : ''}`} onAction={onAction} />;
          })}
        </div>
        <div className="actions">
          <Button label="Mês inteiro" action="day" onAction={onAction} />
          <Button label="+ Gasto" action="expense" className="primary" onAction={onAction} />
        </div>
      </Card>
      <Card title={day ? `Dia ${day}` : 'Mês inteiro'}>
        <Amount cents={L.sum(filtered)} />
        {filtered.map(expense => <ExpenseRow key={expense.id} expense={expense} onAction={onAction} />)}
        {!filtered.length && <p>Nenhum lançamento.</p>}
        <MoneyRow label="Mês anterior" cents={L.sum(L.entries(rows, L.shift(selected, -1)))} />
      </Card>
    </>
  );
}

function Monthly({ rows, expenses, onAction }: { rows: Ledger; expenses: Expense[]; onAction: Action }) {
  const monthly = L.expenseRoots(rows)
    .filter(expense => expense.monthlyRates?.length && expense.endsBefore == null)
    .map(expense => L.occurrence(expense, Math.max(L.month(new Date()), expense.monthlyRates![0].start)))
    .filter((expense): expense is Expense => expense != null);
  return (
    <>
      <Card title="Total deste mês">
        <Amount cents={L.sum(expenses.filter(expense => expense.monthlyRates?.length))} />
        <Button label="+ Nova cobrança" action="recurring" className="primary" onAction={onAction} />
      </Card>
      <Card title="Cobranças mensais">
        {monthly.length ? monthly.map(expense => (
          <ExpenseRow key={expense.id} expense={expense} onAction={onAction} />
        )) : <p>Nenhuma cobrança cadastrada.</p>}
      </Card>
    </>
  );
}

function SavingsActions({ isGoal, name = '', onAction }: { isGoal?: boolean; name?: string; onAction: Action }) {
  return (
    <div className="actions savings-actions">
      <Button label="Guardar" action={isGoal ? 'addGoal' : 'deposit'} arg={name} onAction={onAction} />
      <Button label="Retirar" action={isGoal ? 'withdrawGoal' : 'withdraw'} arg={name} onAction={onAction} />
      <Button label="Editar" action={isGoal ? 'editGoal' : 'rename'} arg={name} onAction={onAction} />
      <Button label="Excluir" action={isGoal ? 'delete' : 'deleteBox'} arg={isGoal ? 'goal' : name} className="danger" onAction={onAction} />
    </div>
  );
}

function GoalScreen({ goal, budget, spent, expenses, onAction }: Pick<FinancialProps, 'budget' | 'spent' | 'expenses' | 'onAction'> & { goal?: Goal | null }) {
  if (!goal) return <Card><Button label="Criar meta" action="goal" className="primary" onAction={onAction} /></Card>;
  const today = new Date();
  const remain = Math.max(0, goal.target - goal.saved);
  const deadline = L.fromSwift(goal.deadline);
  const months = Math.max(1, (deadline.getFullYear() - today.getFullYear()) * 12 + deadline.getMonth() - today.getMonth() + 1);
  const average = Math.ceil(remain / months);
  const now = Math.min(average, Math.max(0, budget - spent));
  const future = months > 1 ? Math.ceil((remain - now) / (months - 1)) : 0;
  const uncovered = months === 1 ? remain - now : Math.max(0, future - (budget - spent) -
    L.sum(expenses.filter(expense => !expense.fixed && expense.category !== 'Gastos fixos')));
  return (
    <>
      <Card title={goal.title}>
        <Amount cents={goal.saved} />
        <progress max={Math.max(1, goal.target)} value={Math.min(goal.saved, goal.target)} />
        <p>De {L.money(goal.target)} · até {deadline.toLocaleDateString('pt-BR')}</p>
        <p>{goal.notes}</p>
        <SavingsActions isGoal onAction={onAction} />
      </Card>
      <Card title="Plano de economia">
        {remain === 0 ? <p>Meta alcançada!</p> : L.stamp(deadline) < L.stamp(today) ? <p>Prazo encerrado.</p> :
          <>
            <MoneyRow label="Falta guardar" cents={remain} />
            <MoneyRow label="Reserve neste mês" cents={now} />
            {months > 1 && <MoneyRow label="Por mês depois" cents={future} />}
            <MoneyRow label="Valor ainda sem cobertura" cents={uncovered} />
          </>}
      </Card>
    </>
  );
}

function Savings({ savings, onAction }: Pick<FinancialProps, 'savings' | 'onAction'>) {
  const groups = new Map<string, Deposit[]>();
  for (const item of savings) {
    const items = groups.get(item.box);
    if (items) items.push(item);
    else groups.set(item.box, [item]);
  }
  return (
    <>
      <Card title="Total guardado" className="hero">
        <Amount cents={L.sum(savings)} />
        <Button label="Nova caixinha" action="deposit" className="primary" onAction={onAction} />
      </Card>
      {[...groups].map(([name, items]) => (
        <Card title={name} key={name}>
          <Amount cents={L.sum(items)} />
          <SavingsActions name={name} onAction={onAction} />
          <details>
            <summary>Ver histórico</summary>
            {items.map(item => (
              <div className="row entry" key={item.id}>
                <span>{item.cents < 0 ? 'Retirada' : 'Depósito'}
                  <small>{L.date(Math.floor(item.day / 100), item.day % 100).toLocaleDateString('pt-BR')}</small>
                </span>
                <strong>{L.money(item.cents)}</strong>
              </div>
            ))}
          </details>
        </Card>
      ))}
      {!groups.size && <p>Crie sua primeira caixinha.</p>}
    </>
  );
}

function AppearanceCard({ themeOptions, theme, onAction }: Pick<ScreenProps, 'themeOptions' | 'theme' | 'onAction'>) {
  return (
    <Card title="Aparência">
      <div className="theme-options" role="group" aria-label="Escolher tema">
        {themeOptions.map(([id, text, accentColor, backgroundColor]) => (
          <button key={id} type="button" data-action="theme" data-arg={id}
            aria-pressed={theme === id} onClick={() => onAction('theme', id)}>
            <span className="theme-swatch" aria-hidden="true"
              style={{ '--preview-accent': accentColor, '--preview-bg': backgroundColor } as CSSProperties} />
            <span>{text}</span>
            <span className="theme-check" aria-hidden="true">✓</span>
          </button>
        ))}
      </div>
    </Card>
  );
}

function BackupCard({ backupMessage, onAction }: Pick<ScreenProps, 'backupMessage' | 'onAction'>) {
  return (
    <Card title="Backup dos dados">
      <p>Salve ou restaure seus dados com um arquivo protegido por senha, compatível com o Mac e o PWA.</p>
      <div className="actions">
        <Button label="Exportar backup" action="exportBackup" onAction={onAction} />
        <Button label="Importar backup" action="importBackup" onAction={onAction} />
      </div>
      {backupMessage && <p role="status">{backupMessage}</p>}
    </Card>
  );
}

export function describeCloudValue(value?: LedgerValue | null): string {
  if (!value || value.deleted) return 'Registro excluído';
  if (value.expense) return value.expense._0.title + ' · ' + L.money(value.expense._0.cents);
  if (value.goal) return value.goal._0.title + ' · ' + L.money(value.goal._0.saved);
  if (value.budget) return L.money(value.budget._0);
  return 'Registro';
}

function AccountCard({ cloudEnabled, cloudLoading, cloudStoreReady, cloud, cloudMessage, onAction }:
  Pick<ScreenProps, 'cloudEnabled' | 'cloudLoading' | 'cloudStoreReady' | 'cloud' | 'cloudMessage' | 'onAction'>) {
  if (!cloudEnabled) return null;
  const message = cloudMessage && <p role="status">{cloudMessage}</p>;
  if (cloudLoading) return <Card title="Conta"><p>Abrindo dados deste aparelho…</p></Card>;
  if (!cloudStoreReady) return <Card title="Conta">{message}</Card>;
  if (cloud) {
    const conflicts = cloud.state.queue.filter(item => item.conflict);
    return (
      <Card title="Conta">
        <p>{cloud.profile.session?.email}</p>
        <div className="actions">
          <Button label="Sincronizar agora" action="sync" onAction={onAction} />
          <Button label="Renovar sessão" action="accountLogin" onAction={onAction} />
          <Button label="Copiar dados locais" action="accountCopy" onAction={onAction} />
          <Button label="Sair da conta" action="accountLogout" onAction={onAction} />
        </div>
        {!!cloud.state.queue.length && <p>Alterações pendentes: {cloud.state.queue.length}</p>}
        {message}
        {conflicts.map(op => (
          <div className="entry" key={op.operation}>
            <strong>{describeCloudValue(op.value)}</strong>
            <p>{op.conflict === 'balance'
              ? 'Saldo insuficiente após sincronizar os outros aparelhos.'
              : 'Na conta: ' + describeCloudValue(cloud.state.heads[op.record]?.value)}</p>
            <div className="actions">
              <Button label="Usar versão da conta" action="accountKeepRemote" arg={op.record} onAction={onAction} />
              {op.conflict !== 'balance' &&
                <Button label="Enviar minha versão" action="accountKeepLocal" arg={op.record} onAction={onAction} />}
            </div>
          </div>
        ))}
      </Card>
    );
  }
  return (
    <Card title="Conta">
      <div className="actions">
        <Button label="Entrar" action="accountLogin" className="primary" onAction={onAction} />
        <Button label="Criar conta" action="accountSignup" onAction={onAction} />
        <Button label="Confirmar e-mail" action="accountConfirm" onAction={onAction} />
        <Button label="Esqueci minha senha" action="accountRecover" onAction={onAction} />
      </div>
      {message}
    </Card>
  );
}

function Settings(props: ScreenProps) {
  const { cloud, pair, onAction } = props;
  return (
    <>
      {!props.wide && <h1>Ajustes</h1>}
      <AccountCard {...props} />
      <BackupCard {...props} />
      {!cloud && (
        <Card title="Sincronização">
          <p>{pair ? `Conectado a ${pair.origin}` : 'Cole o mesmo link privado usado no Mac.'}</p>
          <div className="actions sync-actions">
            <Button label={pair ? 'Alterar link de sincronização' : 'Conectar link'} action="pair" className="primary" onAction={onAction} />
            {pair && <Button label="Sincronizar agora" action="sync" onAction={onAction} />}
          </div>
          <p>Os dados compartilhados são criptografados antes do envio. O navegador precisa ter acesso ao servidor de sincronização.</p>
        </Card>
      )}
      <div className="settings-last-row">
        <Card title="Instalar no iPhone">
          <p>Abra no Safari, toque em Compartilhar → Adicionar à Tela de Início. Abra pelo novo ícone.</p>
          <p>Seus registros são salvos neste aparelho.</p>
        </Card>
        <AppearanceCard {...props} />
      </div>
    </>
  );
}

interface AccountView {
  profile: { session?: { email?: string | null } | null };
  state: {
    queue: readonly { operation: string; record: string; conflict?: string | null; value: LedgerValue }[];
    heads: Record<string, { value?: LedgerValue }>;
  };
}

export interface ScreenProps {
  active: Page;
  wide?: boolean;
  rows: Ledger;
  selected: number;
  day: number | null;
  theme: string;
  themeOptions: readonly ThemeOption[];
  pair: Pair | null;
  cloudEnabled: boolean;
  cloudLoading: boolean;
  cloudStoreReady: boolean;
  cloud?: AccountView | null;
  cloudMessage: string;
  backupMessage: string;
  onAction: Action;
}

export function Screen(props: ScreenProps) {
  const { active, onAction, rows } = props;
  const expenses = L.entries(rows, L.month(new Date()));
  const financial = {
    expenses, spent: L.sum(expenses),
    budget: L.value(rows.budget, 'budget') || 0,
    savings: L.deposits(rows), onAction
  };
  const group = groupOf(active);
  if (props.wide) {
    return (
      <>
        <div className="screen-heading">
          {active === 'home' && <p className="screen-period">{new Date().toLocaleDateString('pt-BR', {month: 'long', year: 'numeric'})}</p>}
          <h1>{desktopPages.find(([id]) => id === active)?.[1]}</h1>
        </div>
        <div className="section-content" data-page={active}>
          {active === 'home' && <Home {...financial} />}
          {active === 'agenda' && <Agenda {...props} />}
          {active === 'monthly' && <Monthly {...financial} rows={rows} />}
          {active === 'goal' && <GoalScreen goal={L.value(rows.goal, 'goal')} {...financial} />}
          {active === 'savings' && <Savings {...financial} />}
          {active === 'settings' && <Settings {...props} />}
        </div>
      </>
    );
  }
  if (active === 'home') return <Home {...financial} />;
  if (active === 'settings') return <Settings {...props} />;
  return (
    <>
      <h1>{pages.find(([id]) => id === group)?.[1]}</h1>
      <SectionPicker active={active} group={group} onAction={onAction} />
      <div className="section-content">
        {active === 'agenda' && <Agenda {...props} />}
        {active === 'monthly' && <Monthly {...financial} rows={rows} />}
        {active === 'goal' && <GoalScreen goal={L.value(rows.goal, 'goal')} {...financial} />}
        {active === 'savings' && <Savings {...financial} />}
      </div>
    </>
  );
}
