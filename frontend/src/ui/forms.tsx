import type { InputHTMLAttributes, ReactNode } from 'react';
import { displayCents } from './money-input.js';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  name: string;
}

export function Field({ label, ...props }: InputProps) {
  return <label>{label}<input {...props} /></label>;
}

export function MoneyField({ name, label, cents = 0 }: {name: string; label: string; cents?: number}) {
  return <Field name={name} label={label} defaultValue={displayCents(cents)}
    data-money="" type="text" inputMode="numeric" autoComplete="off" required />;
}

export function SelectField({name, label, defaultValue, children}: {
  name: string; label: string; defaultValue?: string; children: ReactNode
}) {
  return <label>{label}<select name={name} defaultValue={defaultValue}>{children}</select></label>;
}

export function formText(form: FormData, key: string): string {
  const value = form.get(key);
  if (typeof value !== 'string') throw Error('Preencha os campos obrigatórios.');
  return value;
}

export const required = {required: true};
export const emailField = (email = '') => <Field name="email" label="E-mail" type="email" defaultValue={email} required autoComplete="email" />;
export const passwordField = (fresh = false) => <Field name="password" label={fresh ? 'Nova senha' : 'Senha'} type="password" required
  minLength={fresh ? 8 : undefined} autoComplete={fresh ? 'new-password' : 'current-password'} />;
export const emailCode = (onChange?: () => void) => <><Field name="code" label="Código ou link do e-mail" type="password"
  required autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} onInput={onChange} />
  <p>Se recebeu um link, copie o endereço do botão do e-mail antes de abrir.</p></>;
