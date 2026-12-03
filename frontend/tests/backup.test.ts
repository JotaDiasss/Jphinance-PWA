import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeBackup, encodeBackup, mergeBackup, planBackup } from '../src/services/backup.js';
import { content, depositKey, deposits, renameBox, value } from '../src/domain/ledger.js';

const password = 'Café com leite 💚';
const id = 'B0F9B4A9-D06D-4105-870A-4721085D3936';
const deleted = '80155F48-2999-4FDF-B2A0-C88CBD86E4F6';
const movement = depositKey('Viagem São João', new Date(2025, 2, 20));
const entry = (clock, type, data) => ({ clock, device: 'source', value: content(type, data) });
const rows = {
  [id]: entry(2, 'expense', {
    id, title: 'Mercado', cents: 19500, category: 'Comida', date: 764640000, fixed: true, civilDay: 20250320,
    monthlyRates: [{ start: 202503, title: 'Mercado', cents: 19500, day: 31, category: 'Comida' }],
    endsBefore: 202604
  }),
  [movement]: entry(3, 'budget', -444),
  [deleted]: entry(4, 'deleted'),
  goal: entry(5, 'goal', { title: 'Verão', target: 50000, saved: 3400, deadline: 799099200, notes: 'Voo e hotel' }),
  budget: entry(6, 'budget', 530000)
};

test('backup preserva tipos, datas e valores e exige a senha correta', async () => {
  const json = await encodeBackup(rows, password);
  const packet = JSON.parse(json);
  assert.equal(packet.format, 'jphinance.backup');
  assert.equal(packet.version, 1);
  assert.ok(!json.includes('Mercado'));
  const restored = await decodeBackup(json, password.normalize('NFD'));
  assert.deepEqual({...restored}, rows);
  await assert.rejects(decodeBackup(json, 'senha errada'), /senha/);
  packet.data = (packet.data[0] === 'A' ? 'B' : 'A') + packet.data.slice(1);
  await assert.rejects(decodeBackup(JSON.stringify(packet), password), /alterado/);
  await assert.rejects(decodeBackup(JSON.stringify(rows), password), /backup válido/);
  await assert.rejects(decodeBackup(JSON.stringify({...packet, version: 2}), password), /versão/);
  await assert.rejects(encodeBackup({...rows, [id]: entry(2, 'expense', {id})}, password), /backup válido/);
});

test('prévia e importação mantêm os dados locais por padrão e evitam duplicatas', async () => {
  const backup = await decodeBackup(await encodeBackup(rows, password), password);
  const local = { budget: entry(9, 'budget', 12000), [id]: entry(8, 'deleted') };
  const plan = planBackup(local, backup);
  assert.equal(plan.additions.length, 3);
  assert.equal(plan.conflicts.length, 2);
  const kept = mergeBackup(local, backup, plan, false, 'destination');
  assert.equal(kept.count, 3);
  assert.equal(kept.rows[id], local[id]);
  assert.equal(value(kept.rows.budget, 'budget'), 12000);
  const nextPlan = planBackup(kept.rows, backup);
  assert.equal(nextPlan.unchanged, 3);
  assert.equal(mergeBackup(kept.rows, backup, nextPlan, false, 'destination').count, 0);
  const replaced = mergeBackup(kept.rows, backup, nextPlan, true, 'destination');
  assert.equal(replaced.count, 2);
  assert.equal(value(replaced.rows.budget, 'budget'), 530000);
  assert.equal(value(replaced.rows[movement], 'budget'), -444);
  assert.ok(replaced.rows[id].clock > kept.rows.goal.clock);
  assert.equal(planBackup(replaced.rows, backup).unchanged, 5);
});

test('importar uma caixinha renomeada preserva uma única cópia da movimentação', () => {
  const original = { [movement]: entry(1, 'budget', 550) };
  const renamed = renameBox(original, 'Viagem São João', 'Férias', 'source');
  for (const [local, backup, localName, backupName] of [
    [original, renamed, 'Viagem São João', 'Férias'],
    [renamed, original, 'Férias', 'Viagem São João']
  ]) {
    const plan = planBackup(local, backup);
    const kept = mergeBackup(local, backup, plan, false, 'destination');
    assert.deepEqual(deposits(kept.rows).map(({box, cents}) => [box, cents]), [[localName, 550]]);
    const replaced = mergeBackup(local, backup, plan, true, 'destination');
    assert.deepEqual(deposits(replaced.rows).map(({box, cents}) => [box, cents]), [[backupName, 550]]);
    assert.equal(mergeBackup(replaced.rows, backup, planBackup(replaced.rows, backup), true, 'destination').count, 0);
  }
});
