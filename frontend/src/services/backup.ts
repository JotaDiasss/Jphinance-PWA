import { b64, un64, categories } from '../domain/ledger.js';
import type { Category, Expense, Goal, Ledger, LedgerValue, MonthlyRate } from '../domain/ledger.js';

export interface BackupPlan {
  additions: string[];
  conflicts: Array<[string, LedgerValue | null, LedgerValue]>;
  unchanged: number;
}

export const maxBackupBytes = 32 * 1024 * 1024;
export const minimumBackupPasswordLength = 8;
const format = 'jphinance.backup';
const version = 1;
const utf8 = new TextEncoder();
const text = new TextDecoder('utf-8', { fatal: true });
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const validCategories = new Set<string>([...categories, 'Gastos fixos']);
const invalid = () => new Error('O arquivo não é um backup válido do Jphinance.');
const tooLarge = () => new Error('O backup excede o limite de 32 MB.');
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string';
const integer = (value: unknown): value is number => Number.isSafeInteger(value);
const month = (value: unknown): value is number => integer(value) && value >= 101 && value <= 999912 && value % 100 >= 1 && value % 100 <= 12;
const date = (value: unknown): value is number => typeof value === 'number' && Math.abs(value + 978307200) <= 8_640_000_000_000;

function civilDay(value: unknown): value is number {
  if (!integer(value) || !month(Math.trunc(value / 100))) return false;
  const year = Math.trunc(value / 10000);
  const monthNumber = Math.trunc(value / 100) % 100;
  const day = value % 100;
  const check = new Date(0);
  check.setUTCFullYear(year, monthNumber - 1, day);
  return check.getUTCMonth() === monthNumber - 1 && check.getUTCDate() === day;
}

function movementKey(id: string) {
  const [prefix, key, day, name, ...rest] = id.split(':');
  if (prefix !== 'savings.v1' || !uuid.test(key) || !/^\d+$/.test(day) || !civilDay(Number(day)) || !name || rest.length) return false;
  try {
    return text.decode(un64(name)).length > 0;
  } catch {
    return false;
  }
}

function optional<T>(value: unknown, predicate: (value: unknown) => value is T): T | undefined {
  if (value == null) return undefined;
  if (!predicate(value)) throw invalid();
  return value;
}

function category(value: unknown): Category {
  if (value == null) return 'Outros';
  if (!string(value)) throw invalid();
  return validCategories.has(value) ? value as Category : 'Outros';
}

function normalizeExpense(value: unknown, id: string): Expense {
  if (!object(value) || value.id !== id || id !== id.toUpperCase() || !uuid.test(id) ||
      !string(value.title) || !integer(value.cents) || !date(value.date) || typeof value.fixed !== 'boolean') throw invalid();
  const expense: Expense = { id, title: value.title, cents: value.cents, category: category(value.category), date: value.date, fixed: value.fixed };
  const civil = optional(value.civilDay, civilDay);
  const ends = optional(value.endsBefore, month);
  if (civil !== undefined) expense.civilDay = civil;
  if (ends !== undefined) expense.endsBefore = ends;
  if (value.monthlyRates != null) {
    if (!Array.isArray(value.monthlyRates)) throw invalid();
    expense.monthlyRates = value.monthlyRates.map(rate => {
      if (!object(rate) || !month(rate.start) || !string(rate.title) || !integer(rate.cents) ||
          !integer(rate.day) || rate.day < 1 || rate.day > 31) throw invalid();
      const normalized: MonthlyRate = { start: rate.start, title: rate.title, cents: rate.cents, day: rate.day };
      if (rate.category != null) normalized.category = category(rate.category);
      return normalized;
    });
  }
  return expense;
}

export function normalizeValue(id: string, value: unknown): LedgerValue {
  if (!object(value)) throw invalid();
  const keys = Object.keys(value);
  if (keys.length !== 1) throw invalid();
  const type = keys[0];
  const container = value[type];
  if (!object(container)) throw invalid();
  const payload = container._0;
  switch (type) {
    case 'deleted':
      if (id !== 'budget' && id !== 'goal' && !uuid.test(id) && !movementKey(id)) throw invalid();
      return { deleted: {} };
    case 'budget':
      if (!integer(payload) || (id !== 'budget' && (!movementKey(id) || payload === 0))) throw invalid();
      return { budget: { _0: payload } };
    case 'goal': {
      if (id !== 'goal' || !object(payload) || !string(payload.title) || !integer(payload.target) ||
          !integer(payload.saved) || !date(payload.deadline)) throw invalid();
      const goal: Goal = { title: payload.title, target: payload.target, saved: payload.saved, deadline: payload.deadline };
      const notes = optional(payload.notes, string);
      if (notes !== undefined) goal.notes = notes;
      return { goal: { _0: goal } };
    }
    case 'expense':
      return { expense: { _0: normalizeExpense(payload, id) } };
    default: throw invalid();
  }
}

function normalizeLedger(rows: unknown): Ledger {
  if (!object(rows)) throw invalid();
  const normalized: Ledger = Object.create(null);
  for (const [id, entry] of Object.entries(rows)) {
    if (!object(entry) || !integer(entry.clock) || entry.clock < 0 || !string(entry.device) || !entry.device.length) throw invalid();
    normalized[id] = { clock: entry.clock, device: entry.device, value: normalizeValue(id, entry.value) };
  }
  return normalized;
}

async function deriveKey(password: string, salt: BufferSource) {
  const material = await crypto.subtle.importKey('raw', utf8.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function encodeBytes(bytes: ArrayBuffer) {
  const input = new Uint8Array(bytes);
  let output = '';
  for (let index = 0; index < input.length; index += 24576) {
    output += b64(input.subarray(index, index + 24576));
  }
  return output;
}

export async function encodeBackup(rows: Ledger, password: string) {
  const plaintext = utf8.encode(JSON.stringify(normalizeLedger(rows)));
  if (Math.ceil((plaintext.length + 16) / 3) * 4 >= maxBackupBytes) throw tooLarge();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), plaintext);
  const file = JSON.stringify({ format, version, salt: b64(salt), iv: b64(iv), data: encodeBytes(data) });
  if (file.length > maxBackupBytes) throw tooLarge();
  return file;
}

export async function decodeBackup(file: string, password: string): Promise<Ledger> {
  if (file.length > maxBackupBytes) throw tooLarge();
  let packet: unknown;
  try {
    packet = JSON.parse(file);
  } catch {
    throw invalid();
  }
  if (!object(packet) || packet.format !== format || !integer(packet.version)) throw invalid();
  if (packet.version !== version) throw new Error('Esta versão do Jphinance não consegue abrir este formato de backup.');
  let salt, iv, data;
  try {
    if (!string(packet.salt) || !string(packet.iv) || !string(packet.data)) throw invalid();
    salt = un64(packet.salt);
    iv = un64(packet.iv);
    data = un64(packet.data);
    if (salt.length !== 16 || iv.length !== 12 || data.length < 16) throw invalid();
  } catch {
    throw invalid();
  }
  const key = await deriveKey(password, salt);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  } catch {
    throw new Error('A senha está incorreta ou o arquivo foi alterado.');
  }
  try {
    return normalizeLedger(JSON.parse(text.decode(plaintext)));
  } catch {
    throw invalid();
  }
}

const movementID = (key: string) => key.startsWith('savings.v1:') ? key.split(':', 2)[1] : null;

function movements(rows: Ledger) {
  const groups = new Map<string, string[]>();
  for (const key of Object.keys(rows)) {
    const id = movementID(key);
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(key);
  }
  return groups;
}

export function planBackup(local: Ledger, backup: Ledger): BackupPlan {
  const additions: string[] = [];
  const conflicts: BackupPlan['conflicts'] = [];
  let unchanged = 0;
  const localMovements = movements(local);
  const backupMovements = movements(backup);
  const renamed = new Set<string | null>();
  for (const [id, keys] of backupMovements) {
    if (!localMovements.has(id)) continue;
    const current = localMovements.get(id)!.filter(key => !local[key].value.deleted).sort();
    const incoming = keys.filter(key => !backup[key].value.deleted).sort();
    if (JSON.stringify(current) !== JSON.stringify(incoming)) renamed.add(id);
  }
  for (const [id, entry] of Object.entries(backup)) {
    const current = Object.hasOwn(local, id) ? normalizeValue(id, local[id].value) : null;
    const incoming = entry.value;
    if (JSON.stringify(current) === JSON.stringify(incoming)) {
      unchanged += 1;
    } else if (current || renamed.has(movementID(id))) {
      conflicts.push([id, current, incoming]);
    } else {
      additions.push(id);
    }
  }
  for (const id of renamed) {
    for (const key of localMovements.get(id!)!) {
      if (!Object.hasOwn(backup, key) && !local[key].value.deleted) {
        conflicts.push([key, normalizeValue(key, local[key].value), { deleted: {} }]);
      }
    }
  }
  additions.sort();
  conflicts.sort(([a], [b]) => a < b ? -1 : Number(a > b));
  return { additions, conflicts, unchanged };
}

export function mergeBackup(local: Ledger, backup: Ledger, plan: BackupPlan, useBackup: boolean, device: string) {
  const changes: Array<[string, LedgerValue]> = plan.additions.map(id => [id, backup[id].value]);
  if (useBackup) {
    for (const [id, , incoming] of plan.conflicts) changes.push([id, incoming]);
  }
  if (!changes.length) return { rows: local, count: 0 };
  let clock = 0;
  for (const source of [local, backup]) {
    for (const entry of Object.values(source)) clock = Math.max(clock, entry.clock);
  }
  if (clock >= Number.MAX_SAFE_INTEGER - changes.length) throw invalid();
  const rows: Ledger = Object.assign(Object.create(null), local);
  for (const [id, value] of changes) rows[id] = { clock: ++clock, device, value };
  return { rows, count: changes.length };
}
