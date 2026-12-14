import { afterEach, describe, expect, test } from "bun:test";
import { API_KEY, createApi, getApi, notifyApiListeners, publishApi } from "../src/api.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import type { Config } from "../src/config.js";
import { formatTimestamp } from "../src/timestamps.js";

const ms = Date.UTC(2026, 5, 15, 9, 30, 5);
const sameDay = ms + 60_000;
const nextDay = ms + 24 * 60 * 60 * 1000;

const withdraw: Array<() => void> = [];
const publish = (config: Config): void => {
  withdraw.push(publishApi(() => config));
};

afterEach(() => {
  while (withdraw.length > 0) {
    withdraw.pop()?.();
  }
  Reflect.deleteProperty(globalThis, API_KEY);
});

describe("message timestamps service", () => {
  test("is absent until the plugin publishes it", () => {
    expect(getApi()).toBeUndefined();
    publish({ ...DEFAULT_CONFIG });
    expect(getApi()?.version).toBe(1);
  });

  test("can be found with the symbol alone, as another plugin does", () => {
    publish({ ...DEFAULT_CONFIG });
    const found = (globalThis as Record<symbol, unknown>)[Symbol.for("message-timestamps.api")];
    expect(found).toBe(getApi());
  });

  test("formats exactly as message timestamps are shown", () => {
    const config: Config = { ...DEFAULT_CONFIG, dateFormat: "ymd", showSeconds: false };
    const api = createApi(() => config);
    const options = {
      showDate: config.showDate,
      showSeconds: config.showSeconds,
      dateFormat: config.dateFormat,
      datePattern: config.datePattern,
      hourFormat: config.hourFormat,
    };
    expect(api.format(ms, sameDay)).toBe(formatTimestamp(ms, options, sameDay));
    expect(api.format(ms, nextDay)).toBe(formatTimestamp(ms, options, nextDay));
    expect(api.format(ms, nextDay)).toContain("2026-06-15");
  });

  test("follows the live settings", () => {
    const config: Config = { ...DEFAULT_CONFIG, showDate: true, dateFormat: "ymd" };
    const api = createApi(() => config);
    expect(api.enabled()).toBe(true);
    expect(api.format(ms, nextDay)).toContain("2026-06-15");
    config.showDate = false;
    config.enabled = false;
    expect(api.enabled()).toBe(false);
    expect(api.format(ms, nextDay)).not.toContain("2026");
  });

  test("tells subscribers about changes until they unsubscribe", () => {
    publish({ ...DEFAULT_CONFIG });
    let calls = 0;
    const stop = getApi()!.subscribe(() => {
      calls += 1;
    });
    notifyApiListeners();
    notifyApiListeners();
    expect(calls).toBe(2);
    stop();
    notifyApiListeners();
    expect(calls).toBe(2);
  });

  test("a failing subscriber does not stop the others", () => {
    publish({ ...DEFAULT_CONFIG });
    let reached = false;
    const stopBad = getApi()!.subscribe(() => {
      throw new Error("consumer failure");
    });
    const stopGood = getApi()!.subscribe(() => {
      reached = true;
    });
    expect(() => notifyApiListeners()).not.toThrow();
    expect(reached).toBe(true);
    stopBad();
    stopGood();
  });

  test("a subscription outlives a reload of the plugin", () => {
    const first = publishApi(() => ({ ...DEFAULT_CONFIG }));
    let calls = 0;
    const stop = getApi()!.subscribe(() => {
      calls += 1;
    });
    const second = publishApi(() => ({ ...DEFAULT_CONFIG, showSeconds: false }));
    expect(calls).toBe(1);
    // The old generation is cleaned up after the new one took over.
    first();
    expect(getApi()?.format(ms, sameDay)).not.toMatch(/:\d\d:\d\d$/);
    expect(calls).toBe(1);
    second();
    expect(getApi()).toBeUndefined();
    expect(calls).toBe(2);
    stop();
  });

  test("rejects an invalid time instead of failing inside Intl", () => {
    publish({ ...DEFAULT_CONFIG });
    const api = getApi()!;
    const outOfRange: number[] = [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 9e15];
    for (const value of outOfRange) {
      expect(() => api.format(value, sameDay)).toThrow(RangeError);
    }
    expect(() => api.format("1700000000000" as unknown as number, sameDay)).toThrow(TypeError);
    expect(api.format(ms, sameDay)).toContain(":");
  });

  test("withdrawing a generation leaves a newer one in place", () => {
    const first = publishApi(() => ({ ...DEFAULT_CONFIG }));
    const second = publishApi(() => ({ ...DEFAULT_CONFIG, showSeconds: false }));
    const current = getApi();
    first();
    expect(getApi()).toBe(current);
    second();
    expect(getApi()).toBeUndefined();
  });

  test("another version or a foreign value in the slot is not handed out", () => {
    Object.defineProperty(globalThis, API_KEY, { value: { version: 2, format: () => "" }, configurable: true });
    expect(getApi()).toBeUndefined();
    Object.defineProperty(globalThis, API_KEY, { value: "nonsense", configurable: true });
    expect(getApi()).toBeUndefined();
  });
});
