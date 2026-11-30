'use strict';
const test = require('node:test');
const assert = require('node:assert');
const auth = require('../lib/auth');
const { RateLimiter } = require('../lib/ratelimit');
const { costUsd } = require('../lib/usage');

test('parseTokens + checkToken', () => {
  const list = auth.parseTokens('alice:abc, bob:def ,xyz');
  assert.deepEqual(list.map((t) => t.name), ['alice', 'bob', 'user3']);
  assert.equal(auth.checkToken(list, 'def'), 'bob');
  assert.equal(auth.checkToken(list, 'xyz'), 'user3');
  assert.equal(auth.checkToken(list, 'nope'), null);
  assert.equal(auth.checkToken(list, ''), null);
  assert.equal(auth.checkToken(list, undefined), null);
});

test('bearer: Authorization hoặc x-api-key', () => {
  assert.equal(auth.bearer({ headers: { authorization: 'Bearer abc' } }), 'abc');
  assert.equal(auth.bearer({ headers: { 'x-api-key': 'k1' } }), 'k1');
  assert.equal(auth.bearer({ headers: {} }), '');
});

test('rate limiter cửa sổ trượt + blocked', () => {
  const r = new RateLimiter(2, 1000);
  assert.ok(r.take('a', 0).ok); assert.ok(r.take('a', 100).ok);
  const x = r.take('a', 200); assert.ok(!x.ok); assert.ok(x.retryAfterSec >= 1);
  assert.ok(r.blocked('a', 300) > 0); assert.equal(r.blocked('b', 300), 0);
  assert.ok(r.take('a', 1101).ok);
});

test('tính chi phí', () => {
  assert.equal(costUsd({ in: 3, out: 15 }, 1_000_000, 1_000_000), 18);
  assert.ok(Math.abs(costUsd({ in: 0.05, out: 0.4 }, 900_000, 300_000) - 0.165) < 1e-9);
});
