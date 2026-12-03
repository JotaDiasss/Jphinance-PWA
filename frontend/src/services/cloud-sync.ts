import { cloudSession, CloudHTTPError } from './cloud-api.js';
import { cloudRecordID, openCloudRecord, sealCloudRecord } from './cloud-crypto.js';
import { content, deposits, validate, value } from '../domain/ledger.js';
import type { CloudAPI, CloudChange, PushRequest } from './cloud-api.js';
import type { DecodedRecord } from './cloud-crypto.js';
import { isActiveProfile } from './cloud-store.js';
import type { CloudStore, CloudProfile, ActiveCloudProfile } from './cloud-store.js';
import type { Ledger, LedgerValue } from '../domain/ledger.js';

export interface PendingChange {key: string; record: string; value: LedgerValue; goalDelta?: number}
export type Conflict = 'balance' | 'version';
export interface CloudOperation extends PendingChange {
  operation: string; base: number | null; dependsOn: string | null;
  conflict?: Conflict; request?: PushRequest; sentValue?: LedgerValue;
}
export interface CloudHead {version: number; key?: string; value: LedgerValue; lastDeletion?: number}
export interface CloudState {
  cursor: number; caughtUp: boolean; heads: Record<string, CloudHead>; queue: CloudOperation[];
}
interface GuardedValue {proposed: LedgerValue; cursor?: number; conflict?: Conflict; base?: number}

export const emptyCloudState = (): CloudState => ({ cursor: 0, caughtUp: false, heads: {}, queue: [] });
const invalid = () => Error('O servidor retornou dados de sincronização inválidos.');
const deleted = (value: LedgerValue) => Object.hasOwn(value, 'deleted');

export function cloudRows(state: CloudState, pending = true): Ledger {
  const rows: Ledger = Object.create(null);
  for (const head of Object.values(state.heads)) {
    if (head.key) rows[head.key] = { clock: head.version, device: 'cloud', value: head.value };
  }
  if (pending) {
    state.queue.forEach((op, index) => {
      if (op.conflict === 'balance') return;
      rows[op.key] = { clock: state.cursor + index + 1, device: 'local', value: op.value };
    });
  }
  return rows;
}

function sameValue(a: unknown, b: unknown) {
  const canon = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canon);
    if (input && typeof input === 'object') {
      const record = input as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).filter(key => record[key] != null).sort().map(key => [key, canon(record[key])]));
    }
    return input;
  };
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

function nextOperation(state: CloudState, change: PendingChange): CloudOperation {
  const previous = state.queue.findLast(op => op.record === change.record);
  return {
    ...change, operation: crypto.randomUUID(), base: previous ? null : state.heads[change.record]?.version ?? 0,
    dependsOn: previous?.operation ?? null
  };
}

export function appendCloudChanges(state: CloudState, changes: PendingChange[]) {
  for (const change of changes) state.queue.push(nextOperation(state, change));
}

function advanceHead(state: CloudState, operation: CloudOperation | null | undefined, change: Pick<CloudChange, 'record_id' | 'version' | 'deleted'>, record: DecodedRecord | null) {
  const last = state.heads[change.record_id];
  if (!last || last.version < change.version) {
    state.heads[change.record_id] = {
      version: change.version, key: record?.key ?? last?.key ?? operation?.key,
      value: record?.value ?? content('deleted'),
      lastDeletion: change.deleted ? change.version : last?.lastDeletion ?? 0
    };
  } else if (change.deleted && (last.lastDeletion ?? 0) < change.version) {
    last.lastDeletion = change.version;
  }
  if (!operation) return;
  state.queue = state.queue.filter(op => op.operation !== operation.operation);
  for (const op of state.queue) {
    if (op.dependsOn === operation.operation) {
      op.dependsOn = null;
      op.base = change.version;
    }
  }
}

function guardedValue(state: CloudState, op: CloudOperation): GuardedValue | null {
  let proposed = op.value;
  const remote = cloudRows(state, false);
  const amount = value({value: proposed}, 'budget');
  if (op.key.startsWith('savings.v1:') && amount !== undefined && amount < 0) {
    const box = deposits({[op.key]: {value: proposed}})[0]?.box;
    if (!box || deposits(remote).filter(item => item.box === box).reduce((sum, item) => sum + item.cents, 0) < -amount) return null;
    return { proposed, cursor: state.cursor };
  }
  if (op.goalDelta != null) {
    const current = value(remote.goal, 'goal');
    const base = value({value: op.value}, 'goal');
    // Changes to the goal details require an explicit choice.
    if (!current || !base || op.base === null || (state.heads[op.record]?.lastDeletion ?? 0) > op.base || !sameValue({...current, saved: 0}, {...base, saved: 0})) return { proposed, conflict: 'version' };
    const saved = current.saved + op.goalDelta;
    if (!Number.isSafeInteger(saved) || saved < 0) return null;
    proposed = content('goal', {...current, saved});
    return { proposed, cursor: state.cursor, base: state.heads[op.record]?.version };
  }
  return { proposed };
}

export class CloudSync {
  profile: ActiveCloudProfile;
  stopped = false;
  running: Promise<void> | null = null;
  constructor(readonly api: CloudAPI, readonly store: CloudStore, profile: CloudProfile, private readonly onUpdate: (sync: CloudSync) => void = () => {}) {
    if (!isActiveProfile(profile)) throw Error('Entre novamente na sua conta.');
    this.profile = profile;
  }

  get user() { return this.profile.user; }
  get keys() { return this.profile.keys; }
  get state() { return this.profile.state; }
  get rows() { return cloudRows(this.state); }

  async update(modify: (profile: ActiveCloudProfile) => void) {
    if (this.stopped) throw Error('A conta foi encerrada neste aparelho.');
    this.profile = await this.store.update(this.user, active => {
      if (!isActiveProfile(active) || this.stopped) throw Error('Entre novamente na sua conta.');
      modify(active);
      return active;
    });
    if (!this.stopped) this.onUpdate(this);
  }

  async replaceRows(previous: Ledger, next: Ledger, goalDelta?: number) {
    validate(next);
    const changes: PendingChange[] = [];
    for (const [key, entry] of Object.entries(next)) {
      if (sameValue(entry.value, previous[key]?.value)) continue;
      changes.push({
        key, record: await cloudRecordID(this.keys, key), value: entry.value,
        ...(key === 'goal' && goalDelta != null ? {goalDelta} : {})
      });
    }
    if (!changes.length) return;
    const order = Object.fromEntries(deposits(next).map(item => [item.id, item]));
    changes.sort((left, right) => {
      const a = order[left.key], b = order[right.key];
      if (!!a !== !!b) return a ? 1 : -1;
      return (a && b ? a.day - b.day || Number(b.cents > 0) - Number(a.cents > 0) : 0)
        || (left.key < right.key ? -1 : Number(left.key > right.key));
    });
    for (const change of changes) {
      // Validate the eventual wire size before accepting an offline write.
      if (new TextEncoder().encode(JSON.stringify({key: change.key, value: change.value})).length + 16 > 65536) {
        throw Error('O registro excede o tamanho permitido para sincronização.');
      }
    }
    await this.update(profile => {
      const fresh = cloudRows(profile.state);
      if (changes.some(change => !sameValue(fresh[change.key]?.value, previous[change.key]?.value))) {
        throw Error('Os dados mudaram neste aparelho. Reabra o editor antes de salvar.');
      }
      appendCloudChanges(profile.state, changes);
    });
  }

  async resolve(record: string, useLocal: boolean) {
    await this.update(profile => {
      const state = profile.state;
      const pending = state.queue.filter(op => op.record === record);
      const conflict = pending.find(op => op.conflict);
      if (!conflict) return;
      if (useLocal && conflict.conflict === 'balance') throw Error('Ajuste o valor da retirada antes de reenviar.');
      state.queue = state.queue.filter(op => op.record !== record);
      if (useLocal) {
        const { key, value } = pending.at(-1)!;
        appendCloudChanges(state, [{key, record, value}]);
      }
    });
  }

  async token() {
    const latest = await this.store.profile(this.user);
    if (this.stopped || !latest?.session) throw Error('Entre novamente na sua conta.');
    if (latest.session.expires > Date.now() / 1000 + 60) return latest.session.access;
    const session = cloudSession(await this.api.refresh(latest.session.refresh));
    if (session.user !== this.user) throw invalid();
    await this.update(profile => { profile.session = session; });
    return session.access;
  }

  async pull(token: string) {
    for (let count = 0; count < 40; count++) {
      const cursor = this.state.cursor;
      const page = await this.api.pull(token, cursor);
      if (!Array.isArray(page?.changes) || page.changes.some((change, index) => change.version !== cursor + index + 1) ||
          page.next_cursor !== cursor + page.changes.length || (page.has_more && !page.changes.length)) throw invalid();
      const decoded = await Promise.all(page.changes.map(change => change.deleted ? null : openCloudRecord(this.user, this.keys, change)));
      await this.update(({state}) => {
        if (state.cursor !== cursor) throw invalid();
        page.changes.forEach((change, index) => {
          const operation = state.queue.find(op => op.operation === change.operation_id);
          advanceHead(state, operation, change, decoded[index]);
        });
        state.cursor = page.next_cursor;
        state.caughtUp = !page.has_more;
      });
      if (!page.has_more) return true;
    }
    return false;
  }

  async send(token: string, op: CloudOperation) {
    if (!op.request) {
      const candidate = guardedValue(this.state, op);
      if (!candidate || candidate.conflict) {
        await this.update(({state}) => {
          const current = state.queue.find(item => item.operation === op.operation);
          if (current) current.conflict = candidate?.conflict ?? 'balance';
        });
        return true;
      }
      const base = candidate.base ?? op.base;
      if (base === null) throw invalid();
      const request: PushRequest = { p_operation_id: op.operation, p_record_id: op.record, p_base_version: base,
        p_deleted: deleted(candidate.proposed), p_expected_cursor: candidate.cursor };
      if (!request.p_deleted) {
        Object.assign(request, await sealCloudRecord(this.user, this.keys, op.operation, op.record, op.key, candidate.proposed));
      }
      await this.update(({state}) => {
        const target = state.queue.find(item => item.operation === op.operation);
        if (target) { target.request = request; target.sentValue = candidate.proposed; }
      });
      const refreshed = this.state.queue.find(item => item.operation === op.operation);
      if (!refreshed) return true;
      op = refreshed;
    }
    const request = op.request;
    if (!request || !op.sentValue) throw invalid();
    const sentValue = op.sentValue;
    const reply = await this.api.push(token, request);
    switch (reply?.status) {
      case 'applied':
        if (!Number.isSafeInteger(reply.version) || reply.version <= 0) throw invalid();
        await this.update(({state}) => {
          advanceHead(state, op, {record_id: op.record, version: reply.version, deleted: request.p_deleted}, {key: op.key, value: sentValue});
        });
        // Integrate all versions before validating the next guarded operation.
        return this.pull(token);
      case 'refresh_required':
        await this.update(({state}) => {
          const target = state.queue.find(item => item.operation === op.operation);
          if (target) { delete target.request; delete target.sentValue; }
        });
        return this.pull(token);
      case 'conflict': {
        const current = reply.current && !reply.current.deleted ? await openCloudRecord(this.user, this.keys, reply.current) : null;
        await this.update(({state}) => {
          const target = state.queue.find(item => item.operation === op.operation);
          if (!target) return;
          if (reply.current?.record_id !== op.record && reply.current != null) throw invalid();
          if (reply.current) advanceHead(state, null, reply.current, current);
          else delete state.heads[op.record];
          target.conflict = 'version';
        });
        return true;
      }
      default: throw invalid();
    }
  }

  synchronize() {
    if (this.running || this.stopped) return this.running;
    const work = async () => {
      const profile = await this.store.profile(this.user);
      if (!isActiveProfile(profile)) throw Error('Entre novamente na sua conta.');
      this.profile = profile;
      const token = await this.token();
      if (!await this.pull(token)) return;
      for (let count = 0; count < 200 && !this.stopped; count++) {
        const next = this.state.queue.find(op => !op.conflict && !op.dependsOn);
        if (!next || !await this.send(token, next)) break;
      }
    };
    const locks = globalThis.navigator?.locks;
    this.running = Promise.resolve(locks ? locks.request('jphinance-sync/' + this.api.origin + '/' + this.user, work) : work())
      .catch(error => {
        if (error instanceof CloudHTTPError && [401, 403].includes(error.status)) throw Error('Entre novamente na sua conta.');
        throw error;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  async stop() {
    this.stopped = true;
    const user = this.user;
    try {
      // The per-account book and its unsent queue survive sign-out.
      await this.store.update(user, profile => {
        if (!profile) throw Error('Entre novamente na sua conta.');
        return {...profile, keys: null, session: null};
      }, false);
    } catch (error) {
      this.stopped = false;
      throw error;
    }
  }
}
