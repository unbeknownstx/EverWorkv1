import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimate, services } from '../public/pricing.mjs';

test('estimates a mix of area-based and hourly services in cents', () => {
  const items = [
    { id: 'floor-buffing', quantity: 1041, frequency: 'once' },
    { id: 'handyman', quantity: 1, frequency: 'once' },
  ];

  assert.deepEqual(estimate(items), {
    lines: [
      { ...items[0], total: 22902 },
      { ...items[1], total: 17000 },
    ],
    total: 39902,
  });
});

test('applies the minimum to each recurring visit over four weeks', () => {
  const item = { id: 'custodial', quantity: 250 };

  assert.equal(estimate([{ ...item, frequency: 'once' }]).total, 12000);
  assert.equal(estimate([{ ...item, frequency: 'weekly' }]).total, 48000);
  assert.equal(estimate([{ ...item, frequency: 'twice-weekly' }]).total, 96000);
});

test('accepts all service defaults and an empty selection', () => {
  assert.deepEqual(estimate([]), { lines: [], total: 0 });

  const items = services.map(({ id, defaultQuantity }) => ({
    id,
    quantity: defaultQuantity,
    frequency: 'once',
  }));
  assert.equal(estimate(items).lines.length, services.length);
});

test('rejects invalid quantities, service IDs, schedules, and duplicates', () => {
  const item = { id: 'strip-wax', quantity: 1000, frequency: 'once' };

  for (const quantity of [0, 250001, 1.25, '1000', Infinity]) {
    assert.throws(() => estimate([{ ...item, quantity }]), TypeError);
  }
  assert.throws(() => estimate([{ ...item, id: 'roofing' }]), TypeError);
  assert.throws(() => estimate([{ ...item, frequency: 'weekly' }]), TypeError);
  assert.throws(() => estimate([{ ...item, id: 'custodial', frequency: 'daily' }]), TypeError);
  assert.throws(() => estimate([item, item]), TypeError);
  assert.throws(() => estimate(null), TypeError);
});
