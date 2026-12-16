import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../src/config.js";
import type { Config } from "../src/config.js";
import {
  SETTINGS_KEYS,
  openSettingsDialog,
  settingsOptionTitle,
  toggleSetting,
} from "../src/settings-dialog.js";
import type { SettingsDialog } from "../src/settings-dialog.js";

type SelectCall = { title: string; options: Array<{ title: string; value: string }>; current?: string };

type PromptCall = { title: string; description?: string; placeholder?: string; value?: string };

type Harness = {
  dialog: SettingsDialog;
  selects: SelectCall[];
  prompts: PromptCall[];
  alerts: string[];
  ops: string[];
};

function harness(
  replies: Array<string | undefined | Error>,
  saveResult: () => string | null = () => "/tmp/backup",
  promptReplies: Array<string | undefined | Error> = [],
): Harness {
  const selects: SelectCall[] = [];
  const prompts: PromptCall[] = [];
  const alerts: string[] = [];
  const ops: string[] = [];
  const dialog: SettingsDialog = {
    select: async (options) => {
      selects.push({
        title: options.title,
        options: options.options.map((option) => ({ title: option.title, value: option.value })),
        current: options.current,
      });
      const reply = replies.shift();
      if (reply instanceof Error) {
        throw reply;
      }
      return reply;
    },
    prompt: async (options) => {
      prompts.push({
        title: options.title,
        description: options.description,
        placeholder: options.placeholder,
        value: options.value,
      });
      const reply = promptReplies.shift();
      if (reply instanceof Error) {
        throw reply;
      }
      return reply;
    },
    alert: async (options) => {
      ops.push("alert");
      alerts.push(options.message);
    },
  };
  return { dialog, selects, prompts, alerts, ops };
}

describe("settings dialog labels", () => {
  test("formats a switch with its current value", () => {
    expect(settingsOptionTitle("userMessages", true)).toBe("userMessages: on");
    expect(settingsOptionTitle("showDate", false)).toBe("showDate: off");
  });

  test("lists every switch except panelCollapsed, then the format rows and Done", async () => {
    const h = harness(["done"]);
    await openSettingsDialog(h.dialog, () => DEFAULT_CONFIG, () => {}, () => "backup");

    expect(h.selects).toHaveLength(1);
    expect(h.selects[0].options.map((option) => option.value)).toEqual([
      ...SETTINGS_KEYS,
      "dateFormat",
      "hourFormat",
      "datePattern",
      "done",
    ]);
    expect(h.selects[0].options.map((option) => option.value)).not.toContain("panelCollapsed");
    expect(h.selects[0].options.map((option) => option.title)).toContain("showSessionPanel: on");
    expect(h.selects[0].options.map((option) => option.title)).toContain("dateFormat: locale");
    expect(h.selects[0].options.map((option) => option.title)).toContain("hourFormat: locale");
    expect(h.selects[0].options.map((option) => option.title)).toContain("Edit date pattern…");
    expect(h.selects[0].options[h.selects[0].options.length - 1]?.title).toBe("Done");
  });
});

describe("settings dialog loop", () => {
  test("flips, persists, applies and reopens", async () => {
    const state = { config: { ...DEFAULT_CONFIG, showSeconds: true } };
    const h = harness(["showSeconds", "done"]);
    const saved: Config[] = [];
    const applied: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        h.ops.push(`apply:${next.showSeconds ? "on" : "off"}`);
        applied.push(next);
        state.config = next;
      },
      (next) => {
        h.ops.push(`save:${next.showSeconds ? "on" : "off"}`);
        saved.push(next);
        return "backup";
      },
    );

    expect(saved).toHaveLength(1);
    expect(saved[0].showSeconds).toBe(false);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual({ ...DEFAULT_CONFIG, showSeconds: false });
    expect(h.ops).toEqual(["save:off", "apply:off"]);
    expect(h.selects).toHaveLength(2);
    expect(h.selects[0].current).toBeUndefined();
    expect(h.selects[1].current).toBe("showSeconds");
    expect(h.selects[1].options.find((option) => option.value === "showSeconds")?.title).toBe("showSeconds: off");
    expect(h.alerts).toHaveLength(0);
  });

  test("Done closes the loop without writing", async () => {
    const h = harness(["done"]);
    let saves = 0;

    await openSettingsDialog(
      h.dialog,
      () => DEFAULT_CONFIG,
      () => {
        throw new Error("must not apply");
      },
      () => {
        saves += 1;
        return "backup";
      },
    );

    expect(saves).toBe(0);
    expect(h.selects).toHaveLength(1);
  });

  test("a dismissed dialog does not write", async () => {
    const h = harness([undefined]);
    let saves = 0;

    await openSettingsDialog(
      h.dialog,
      () => DEFAULT_CONFIG,
      () => {
        throw new Error("must not apply");
      },
      () => {
        saves += 1;
        return "backup";
      },
    );

    expect(saves).toBe(0);
    expect(h.alerts).toHaveLength(0);
  });

  test("a failed save alerts, keeps the old config and reopens", async () => {
    const state = { config: { ...DEFAULT_CONFIG, showDate: true } };
    const h = harness(["showDate", "done"]);
    const applied: Config[] = [];
    let saves = 0;

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        applied.push(next);
        state.config = next;
      },
      () => {
        saves += 1;
        return null;
      },
    );

    expect(saves).toBe(1);
    expect(applied).toHaveLength(0);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toContain("showDate");
    expect(state.config.showDate).toBe(true);
    expect(h.selects).toHaveLength(2);
    expect(h.selects[1].current).toBe("showDate");
    expect(h.selects[1].options.find((option) => option.value === "showDate")?.title).toBe("showDate: on");
  });

  test("a host failure is reported once instead of rejecting", async () => {
    const h = harness([new Error("dialog gone")]);
    const reported: unknown[] = [];

    await openSettingsDialog(
      h.dialog,
      () => DEFAULT_CONFIG,
      () => {},
      () => "backup",
      (error) => {
        reported.push(error);
      },
    );

    expect(reported).toHaveLength(1);
    expect((reported[0] as Error).message).toBe("dialog gone");
  });
});

describe("format rows", () => {
  test("a cycle row advances, persists once and keeps its focus", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["dateFormat", "done"]);
    const saved: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      (next) => {
        saved.push(next);
        return "backup";
      },
    );

    expect(saved).toHaveLength(1);
    expect(saved[0].dateFormat).toBe("dmy");
    expect(h.selects).toHaveLength(2);
    expect(h.selects[1].current).toBe("dateFormat");
    expect(h.selects[1].options.find((option) => option.value === "dateFormat")?.title).toBe("dateFormat: dmy");
    expect(h.alerts).toHaveLength(0);
  });

  test("the hourFormat row cycles locale to 24", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["hourFormat", "done"]);
    const saved: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      (next) => {
        saved.push(next);
        return "backup";
      },
    );

    expect(saved).toHaveLength(1);
    expect(saved[0].hourFormat).toBe("24");
    expect(h.selects[1].options.find((option) => option.value === "hourFormat")?.title).toBe("hourFormat: 24");
  });

  test("a cycle row wraps around to the first value", async () => {
    const state: { config: Config } = { config: { ...DEFAULT_CONFIG, hourFormat: "12" } };
    const h = harness(["hourFormat", "done"]);
    const saved: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      (next) => {
        saved.push(next);
        return "backup";
      },
    );

    expect(saved[0].hourFormat).toBe("locale");
  });

  test("the pattern row prompts prefilled and saves the trimmed answer", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["datePattern", "done"], undefined, [" YYYY/MM/DD "]);
    const saved: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      (next) => {
        saved.push(next);
        return "backup";
      },
    );

    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0].value).toBe("DD.MM.YYYY");
    expect(saved).toHaveLength(1);
    expect(saved[0].datePattern).toBe("YYYY/MM/DD");
    expect(h.selects[1].current).toBe("datePattern");
    expect(h.alerts).toHaveLength(0);
  });

  test("an empty pattern answer alerts and leaves the value unchanged", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["datePattern", "done"], undefined, ["   "]);
    const saved: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      (next) => {
        saved.push(next);
        return "backup";
      },
    );

    expect(h.prompts).toHaveLength(1);
    expect(saved).toHaveLength(0);
    expect(h.alerts).toHaveLength(1);
    expect(state.config.datePattern).toBe("DD.MM.YYYY");
    expect(h.selects[1].current).toBe("datePattern");
  });

  test("a cancelled pattern prompt reopens without saving", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["datePattern", "done"], undefined, [undefined]);
    let saves = 0;

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      () => {
        saves += 1;
        return "backup";
      },
    );

    expect(h.prompts).toHaveLength(1);
    expect(saves).toBe(0);
    expect(h.alerts).toHaveLength(0);
    expect(state.config.datePattern).toBe("DD.MM.YYYY");
    expect(h.selects).toHaveLength(2);
    expect(h.selects[1].current).toBe("datePattern");
  });

  test("a rejected pattern prompt is reported and saves nothing", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["datePattern"], undefined, [new Error("prompt gone")]);
    const reported: unknown[] = [];
    let saves = 0;

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        state.config = next;
      },
      () => {
        saves += 1;
        return "backup";
      },
      (error) => {
        reported.push(error);
      },
    );

    expect(h.prompts).toHaveLength(1);
    expect(reported).toHaveLength(1);
    expect((reported[0] as Error).message).toBe("prompt gone");
    expect(saves).toBe(0);
    expect(h.alerts).toHaveLength(0);
    expect(state.config.datePattern).toBe("DD.MM.YYYY");
  });

  test("a failed cycle save reverts and does not apply", async () => {
    const state = { config: { ...DEFAULT_CONFIG } };
    const h = harness(["hourFormat", "done"], () => null);
    const applied: Config[] = [];

    await openSettingsDialog(
      h.dialog,
      () => state.config,
      (next) => {
        applied.push(next);
        state.config = next;
      },
      () => null,
    );

    expect(applied).toHaveLength(0);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toContain("hourFormat");
    expect(state.config.hourFormat).toBe("locale");
  });
});

describe("toggleSetting", () => {
  test("flips only the given key", () => {
    const next = toggleSetting(DEFAULT_CONFIG, "assistantMessages");
    expect(next.assistantMessages).toBe(false);
    expect(next.userMessages).toBe(true);
    expect(next).not.toBe(DEFAULT_CONFIG);
  });

  test("flipping twice restores the original", () => {
    expect(toggleSetting(toggleSetting(DEFAULT_CONFIG, "enabled"), "enabled")).toEqual(DEFAULT_CONFIG);
  });
});
