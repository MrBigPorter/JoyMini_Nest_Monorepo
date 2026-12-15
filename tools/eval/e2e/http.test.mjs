import test from "node:test";
import assert from "node:assert/strict";

import { createThrottle } from "./http.mjs";
import { loadConfig } from "./config.mjs";

test("createThrottle：perMinute=0 表示不限流，acquire 不等待", async () => {
  let slept = 0;
  const throttle = createThrottle({
    perMinute: 0,
    sleepImpl: async () => {
      slept += 1;
    },
  });
  assert.equal(throttle.intervalMs, 0);
  await Promise.all([throttle.acquire(), throttle.acquire(), throttle.acquire()]);
  assert.equal(slept, 0);
});

test("createThrottle：正数按间隔排队，负数/非数字拒绝", async () => {
  let clock = 0;
  const waits = [];
  const throttle = createThrottle({
    perMinute: 60,
    now: () => clock,
    sleepImpl: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  assert.equal(throttle.intervalMs, 1000);
  await throttle.acquire();
  await throttle.acquire();
  assert.deepEqual(waits, [1000]);

  assert.throws(() => createThrottle({ perMinute: -1 }), /非负数/);
  assert.throws(() => createThrottle({ perMinute: Number.NaN }), /非负数/);
});

test("loadConfig：测试默认不限流、并发 8；E2E_HTTP_PER_MINUTE=0 放行", () => {
  const defaults = loadConfig({});
  assert.equal(defaults.httpPerMinute, 0);
  assert.equal(defaults.concurrency, 8);
  assert.equal(loadConfig({ E2E_HTTP_PER_MINUTE: "0" }).httpPerMinute, 0);
  assert.equal(loadConfig({ E2E_HTTP_PER_MINUTE: "50" }).httpPerMinute, 50);
  assert.equal(loadConfig({ E2E_CONCURRENCY: "40" }).concurrency, 40);
  assert.throws(() => loadConfig({ E2E_HTTP_PER_MINUTE: "-1" }));
  assert.throws(() => loadConfig({ E2E_CONCURRENCY: "41" }));
});
