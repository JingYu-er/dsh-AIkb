import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheUntilOk } from '../src/application/provision-cache.js';

test('provision cache retries a failed report and then keeps the success', async () => {
  let calls = 0;
  const load = cacheUntilOk(async () => {
    calls += 1;
    return { ok: calls > 1 };
  });
  assert.equal((await load()).ok, false);
  assert.equal(calls, 1);
  assert.equal((await load()).ok, true);
  assert.equal(calls, 2);
  assert.equal((await load()).ok, true);
  assert.equal(calls, 2);
});

test('provision cache retries after a rejected promise', async () => {
  let calls = 0;
  const load = cacheUntilOk(async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary');
    return { ok: true };
  });
  await assert.rejects(load, /temporary/u);
  assert.equal((await load()).ok, true);
  assert.equal(calls, 2);
});

test('concurrent callers share one provisioning attempt', async () => {
  let calls = 0;
  let release: (value: { ok: boolean }) => void = () => {};
  const load = cacheUntilOk(() => {
    calls += 1;
    return new Promise<{ ok: boolean }>((resolve) => {
      release = resolve;
    });
  });
  const first = load();
  const second = load();
  assert.equal(calls, 1);
  release({ ok: true });
  assert.deepEqual(await Promise.all([first, second]), [{ ok: true }, { ok: true }]);
});
