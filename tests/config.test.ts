import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG, isEnabled, validateConfig } from "../src/config.js";

describe("validateConfig", () => {
  test("intoarce valorile implicite pentru intrari non-obiect", () => {
    for (const input of [undefined, null, "text", 42, true]) {
      expect(validateConfig(input)).toEqual(DEFAULT_CONFIG);
    }
  });

  test("aplica doar campurile booleene prezente", () => {
    const config = validateConfig({ showDate: false, showSeconds: false });
    expect(config).toEqual({ ...DEFAULT_CONFIG, showDate: false, showSeconds: false });
  });

  test("ignora cheile necunoscute", () => {
    const config = validateConfig({ enabled: false, extra: true, nested: { a: 1 } });
    expect(config.enabled).toBe(false);
    expect("extra" in config).toBe(false);
    expect("nested" in config).toBe(false);
  });

  test("revine la valori implicite pentru tipuri gresite", () => {
    const config = validateConfig({ enabled: "false", userMessages: 0, showDate: null });
    expect(config).toEqual(DEFAULT_CONFIG);
  });

  test("nu modifica obiectul sursa sau valorile implicite", () => {
    const input = { enabled: false };
    validateConfig(input);
    expect(input).toEqual({ enabled: false });
    expect(DEFAULT_CONFIG.enabled).toBe(true);
    expect(Object.isFrozen(DEFAULT_CONFIG)).toBe(true);
  });

  test("showSessionPanel defaults to true and only accepts booleans", () => {
    expect(DEFAULT_CONFIG.showSessionPanel).toBe(true);
    expect(validateConfig({ showSessionPanel: false }).showSessionPanel).toBe(false);
    expect(validateConfig({ showSessionPanel: "no" }).showSessionPanel).toBe(true);
    expect(validateConfig({ showSessionPanel: undefined }).showSessionPanel).toBe(true);
  });

  test("format keys default and reject unknown values", () => {
    expect(validateConfig({})).toMatchObject({ dateFormat: "locale", datePattern: "DD.MM.YYYY", hourFormat: "locale" });
    expect(validateConfig({ dateFormat: "iso", hourFormat: "13", datePattern: 42 })).toMatchObject({ dateFormat: "locale", datePattern: "DD.MM.YYYY", hourFormat: "locale" });
    expect(validateConfig({ dateFormat: "ymd", hourFormat: "12", datePattern: "YYYY/MM/DD" })).toMatchObject({ dateFormat: "ymd", hourFormat: "12", datePattern: "YYYY/MM/DD" });
  });

  test("panelCollapsed defaults to false and only accepts booleans", () => {
    expect(DEFAULT_CONFIG.panelCollapsed).toBe(false);
    expect(validateConfig({ panelCollapsed: true }).panelCollapsed).toBe(true);
    expect(validateConfig({ panelCollapsed: "yes" }).panelCollapsed).toBe(false);
    expect(validateConfig({ panelCollapsed: undefined }).panelCollapsed).toBe(false);
  });

  test("assistantStartMessages defaults to false and only accepts booleans", () => {
    expect(DEFAULT_CONFIG.assistantStartMessages).toBe(false);
    expect(validateConfig({ assistantStartMessages: true }).assistantStartMessages).toBe(true);
    expect(validateConfig({ assistantStartMessages: "yes" }).assistantStartMessages).toBe(false);
    expect(validateConfig({ assistantStartMessages: undefined }).assistantStartMessages).toBe(false);
  });
});

describe("isEnabled", () => {
  test("tabel de adevar", () => {
    const all = { ...DEFAULT_CONFIG };
    expect(isEnabled(all, "user")).toBe(true);
    expect(isEnabled(all, "assistant")).toBe(true);

    expect(isEnabled({ ...all, enabled: false }, "user")).toBe(false);
    expect(isEnabled({ ...all, enabled: false }, "assistant")).toBe(false);

    expect(isEnabled({ ...all, userMessages: false }, "user")).toBe(false);
    expect(isEnabled({ ...all, userMessages: false }, "assistant")).toBe(true);

    expect(isEnabled({ ...all, assistantMessages: false }, "assistant")).toBe(false);
    expect(isEnabled({ ...all, assistantMessages: false }, "user")).toBe(true);

    expect(isEnabled(all, "assistantStart")).toBe(false);
    expect(isEnabled({ ...all, assistantStartMessages: true }, "assistantStart")).toBe(true);
    expect(isEnabled({ ...all, assistantStartMessages: true, enabled: false }, "assistantStart")).toBe(false);

    expect(isEnabled({ ...all, enabled: false, userMessages: true }, "user")).toBe(false);
  });
});
