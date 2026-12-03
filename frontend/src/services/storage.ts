import { validate, uuid } from '../domain/ledger.js';
import type { Ledger } from '../domain/ledger.js';

export interface Pair {origin: string; secret: string; keepLocal?: boolean}

export function loadState(storage = localStorage) {
  const rows = validate(JSON.parse(storage.getItem('jp.ledger') || '{}'));
  const pair: Pair | null = JSON.parse(storage.getItem('jp.pair') || 'null');
  const device = storage.getItem('jp.device') || uuid();
  storage.setItem('jp.device', device);
  return { rows, pair, device };
}

export function saveLedger(rows: Ledger, storage = localStorage) {
  storage.setItem('jp.ledger', JSON.stringify(validate(rows)));
}

export function savePair(pair: Pair | null, storage = localStorage) {
  storage.setItem('jp.pair', JSON.stringify(pair));
}
