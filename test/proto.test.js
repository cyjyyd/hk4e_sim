'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildQueryRegionList,
  encodeRegionSimpleInfo,
  decodeFields,
} = require('../src/proto');

test('query_region_list protobuf contains expected fields', () => {
  const region = { name: 'os_usa', title: 'Test', type: 'DEV_PUBLIC', dispatchUrl: 'https://example/query_cur_region' };
  const payload = buildQueryRegionList([region], {
    clientSecretKey: Buffer.from('seed-seed-seed'),
    clientCustomConfigEncrypted: Buffer.from('encrypted'),
  });
  const fields = decodeFields(payload);
  assert.ok(fields.some((f) => f.field === 5 && f.value.toString() === 'seed-seed-seed'));
  assert.ok(fields.some((f) => f.field === 6 && f.value.toString() === 'encrypted'));
  assert.ok(fields.some((f) => f.field === 7 && f.value === 1));

  const regionField = fields.find((f) => f.field === 2);
  assert.ok(regionField);
  const regionFields = decodeFields(regionField.value);
  assert.ok(regionFields.some((f) => f.field === 1 && f.value.toString() === 'os_usa'));
  assert.ok(regionFields.some((f) => f.field === 4 && f.value.toString() === 'https://example/query_cur_region'));
});

test('region simple info encodes string fields', () => {
  const bytes = encodeRegionSimpleInfo({ name: 'a', title: 'b', type: 'c', dispatchUrl: 'd' });
  const fields = decodeFields(bytes);
  assert.equal(fields.length, 4);
  assert.deepEqual(
    fields.map((f) => [f.field, f.value.toString()]),
    [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']]
  );
});
