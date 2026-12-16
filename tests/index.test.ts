import { beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

mock.module("@opentui/core", () => ({
  StyledText: class {},
  RGBA: { fromInts: () => ({}) },
  BoxRenderable: class {
    options: { flexDirection: string; gap: number; onMouseDown: () => void };
    children: unknown[] = [];
    constructor(_ctx: unknown, options: { flexDirection: string; gap: number; onMouseDown: () => void }) {
      this.options = options;
    }
    add(child: unknown): void {
      this.children.push(child);
    }
  },
  TextRenderable: class {
    content: string;
    constructor(_ctx: unknown, options: { content?: string }) {
      this.content = options.content ?? "";
    }
  },
}));

import plugin, { toTimeline } from "../src/index.js";
import type { Plugin } from "@opencode/plugin/tui";
import { getApi } from "../src/api.js";
import { loadSettingsFile } from "../src/settings-file.js";

const FRAME_CALLBACK_KEY = Symbol.for("message-timestamps.frame-callback");

type Recorder = {
  frames: number;
  layers: number;
  slashes: string[];
  claims: FakeClaim[];
  released: number;
  callbacks: Array<() => Promise<void>>;
  toasts: string[];
  commands: FakeCommand[];
  dialogOptions: Array<Array<{ title: string; value: string }>>;
  dialogAlerts: string[];
  dialogReplies: Array<string | undefined>;
};

type FakeCommand = {
  slash?: { name?: string };
  run?: () => void | false | Promise<void>;
};

type FakeClaim = {
  render: () => unknown;
  append?: unknown;
  prepend?: unknown;
  before?: unknown;
  after?: unknown;
  replace?: unknown;
};

type FakeRenderer = {
  root: object;
  setFrameCallback?: (callback: () => Promise<void>) => void;
  removeFrameCallback?: (callback: () => Promise<void>) => void;
  requestRender: () => void;
};

type LayerShape = { commands?: readonly FakeCommand[] };

type ContextOptions = {
  settingsPath?: string;
  options?: unknown;
};

function fakeRenderer(recorder: Recorder, withFrameCallback = true): FakeRenderer {
  const renderer: FakeRenderer = { root: {}, requestRender: () => {} };
  if (withFrameCallback) {
    renderer.setFrameCallback = (callback: () => Promise<void>) => {
      recorder.frames += 1;
      recorder.callbacks.push(callback);
    };
    renderer.removeFrameCallback = (_callback: () => Promise<void>) => {};
  }
  return renderer;
}

function fakeContext(renderer: unknown, recorder: Recorder, extra: ContextOptions = {}): Plugin.Context {
  const context = {
    options: extra.options ?? {},
    settingsPath: extra.settingsPath,
    renderer,
    storage: {
      store: (_name: string, _options: unknown) => [
        { enabled: true },
        async (_draft: (draft: { enabled: boolean }) => void): Promise<void> => {},
      ],
    },
    keymap: {
      layer: (factory: () => LayerShape) => {
        recorder.layers += 1;
        for (const command of factory().commands ?? []) {
          recorder.commands.push(command);
          if (command.slash?.name !== undefined) {
            recorder.slashes.push(command.slash.name);
          }
        }
      },
    },
    ui: {
      toast: {
        show: (toast: { message?: string }) => {
          recorder.toasts.push(toast.message ?? "");
        },
      },
      router: { current: () => ({ sessionID: "session-1" }) },
      dialog: {
        select: async (options: { options: ReadonlyArray<{ title: string; value: string }> }) => {
          recorder.dialogOptions.push(options.options.map((option) => ({ title: option.title, value: option.value })));
          return recorder.dialogReplies.shift();
        },
        alert: async (options: { title: string; message: string }) => {
          recorder.dialogAlerts.push(options.message);
        },
      },
      slot: (claim: FakeClaim) => {
        recorder.claims.push(claim);
        return () => {
          recorder.released += 1;
        };
      },
    },
    data: {
      session: {
        message: {
          list: (_sessionID: string) => [{ id: "m1", role: "user", time: { created: Date.now() } }],
        },
      },
    },
  };
  return context as unknown as Plugin.Context;
}

function newRecorder(): Recorder {
  return {
    frames: 0,
    layers: 0,
    slashes: [],
    claims: [],
    released: 0,
    callbacks: [],
    toasts: [],
    commands: [],
    dialogOptions: [],
    dialogAlerts: [],
    dialogReplies: [],
  };
}

async function runSlash(recorder: Recorder, name: string): Promise<void> {
  const command = recorder.commands.find((candidate) => candidate.slash?.name === name);
  if (command?.run === undefined) {
    throw new Error(`no command named ${name}`);
  }
  await command.run();
}

type FakeBox = { options: { onMouseDown: () => void }; children: Array<{ content: string }> };

function panelBox(recorder: Recorder): FakeBox {
  const nodes = recorder.claims[0].render() as unknown[];
  return nodes[0] as FakeBox;
}

function panelContent(recorder: Recorder): string {
  const box = panelBox(recorder);
  return box.children[0]?.content ?? "";
}

function tempSettings(name: string): string {
  return join(tmpdir(), `mt-index-${name}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
}

describe("plugin setup frame callback", () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, FRAME_CALLBACK_KEY);
  });

  test("different renderers each register the frame callback", () => {
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder));
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder));

    expect(recorder.frames).toBe(2);
  });

  test("the same renderer registers the frame callback once but commands still register", () => {
    const recorder = newRecorder();
    const renderer = fakeRenderer(recorder);
    plugin.setup(fakeContext(renderer, recorder));
    plugin.setup(fakeContext(renderer, recorder));

    expect(recorder.frames).toBe(1);
    expect(recorder.layers).toBe(2);
    expect(recorder.slashes).toEqual(["timestamp", "timestamp-settings", "timestamp", "timestamp-settings"]);
  });

  test("cleanup then setup with the same renderer registers again", () => {
    const recorder = newRecorder();
    const renderer = fakeRenderer(recorder);
    const cleanup = plugin.setup(fakeContext(renderer, recorder));
    cleanup();
    plugin.setup(fakeContext(renderer, recorder));

    expect(recorder.frames).toBe(2);
  });

  for (const malformed of [{}, true]) {
    test(`malformed registry value (${JSON.stringify(malformed)}) does not block registration`, () => {
      Object.defineProperty(globalThis, FRAME_CALLBACK_KEY, {
        value: malformed,
        configurable: true,
        writable: true,
      });
      const recorder = newRecorder();

      expect(() => plugin.setup(fakeContext(fakeRenderer(recorder), recorder))).not.toThrow();
      expect(recorder.frames).toBe(1);
      expect(recorder.slashes).toContain("timestamp");
    });
  }

  test("commands register without setFrameCallback", () => {
    const recorder = newRecorder();
    const renderer = fakeRenderer(recorder, false);

    expect(() => plugin.setup(fakeContext(renderer, recorder))).not.toThrow();
    expect(recorder.layers).toBe(1);
    expect(recorder.slashes).toContain("timestamp");
    expect(recorder.frames).toBe(0);
  });
});

describe("plugin sidebar slot", () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, FRAME_CALLBACK_KEY);
  });

  test("registers one sidebar.content claim and releases it on teardown", async () => {
    const recorder = newRecorder();
    const cleanup = plugin.setup(fakeContext(fakeRenderer(recorder), recorder));

    expect(recorder.claims).toHaveLength(1);
    const claim = recorder.claims[0];
    expect(claim.append).toBe("sidebar.content");
    expect(claim.prepend).toBeUndefined();
    expect(claim.before).toBeUndefined();
    expect(claim.after).toBeUndefined();
    expect(claim.replace).toBeUndefined();

    cleanup();
    expect(recorder.released).toBe(1);
  });

  test("the slot render returns one stable box before any session loads", async () => {
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder));

    const nodes = recorder.claims[0].render() as unknown[];
    expect(Array.isArray(nodes)).toBe(true);
    expect(nodes).toHaveLength(1);
    expect(nodes).toEqual(recorder.claims[0].render() as unknown[]);
    expect(panelContent(recorder)).toBe("");
  });
});

describe("plugin settings wiring", () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, FRAME_CALLBACK_KEY);
  });

  const runFrame = async (recorder: Recorder): Promise<void> => {
    await recorder.callbacks[0]();
  };

  test("the settings file overrides plugin options", async () => {
    const settingsPath = tempSettings("file-wins");
    writeFileSync(settingsPath, JSON.stringify({ panelCollapsed: true }));
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath, options: { panelCollapsed: false } }));

    await runFrame(recorder);

    expect(panelContent(recorder)).toContain("▸ Session Timestamp");
  });

  test("plugin options are used when the settings file is absent", async () => {
    const recorder = newRecorder();
    const settingsPath = tempSettings("missing");
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath, options: { panelCollapsed: true } }));

    await runFrame(recorder);

    expect(panelContent(recorder)).toContain("▸ Session Timestamp");
  });

  test("a malformed settings file loads the defaults", async () => {
    const settingsPath = tempSettings("malformed");
    writeFileSync(settingsPath, "{ not json");
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath, options: { panelCollapsed: true } }));

    await runFrame(recorder);

    expect(panelContent(recorder)).toContain("▾ Session Timestamp");
  });

  test("clicking the panel flips, saves and re-renders", async () => {
    const settingsPath = tempSettings("toggle");
    writeFileSync(settingsPath, JSON.stringify({ panelCollapsed: false }));
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));

    panelBox(recorder).options.onMouseDown();
    expect(loadSettingsFile(settingsPath).panelCollapsed).toBe(true);

    await runFrame(recorder);
    expect(panelContent(recorder)).toContain("▸ Session Timestamp");

    panelBox(recorder).options.onMouseDown();
    expect(loadSettingsFile(settingsPath).panelCollapsed).toBe(false);
  });

  test("a failed save notifies and keeps the previous state", async () => {
    const settingsPath = mkdtempSync(join(tmpdir(), "mt-index-dir-"));
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));

    panelBox(recorder).options.onMouseDown();

    expect(recorder.toasts).toHaveLength(1);
    await runFrame(recorder);
    expect(panelContent(recorder)).toContain("▾ Session Timestamp");
  });

  test("the settings command opens the dialog and persists a flip", async () => {
    const settingsPath = tempSettings("dialog");
    writeFileSync(settingsPath, JSON.stringify({ enabled: true, showSeconds: true }));
    const recorder = newRecorder();
    recorder.dialogReplies.push("showSeconds", "done");
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));

    await runSlash(recorder, "timestamp-settings");

    expect(recorder.dialogOptions).toHaveLength(2);
    expect(recorder.dialogOptions[0]?.map((option) => option.title)).toContain("showSeconds: on");
    expect(recorder.dialogOptions[1]?.map((option) => option.title)).toContain("showSeconds: off");
    expect(recorder.dialogOptions[0]?.map((option) => option.value)).not.toContain("panelCollapsed");
    expect(loadSettingsFile(settingsPath).showSeconds).toBe(false);
  });

  test("a dismissed settings dialog writes nothing", async () => {
    const settingsPath = tempSettings("dismissed");
    writeFileSync(settingsPath, JSON.stringify({ showSeconds: true }));
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));

    await runSlash(recorder, "timestamp-settings");

    expect(recorder.dialogOptions).toHaveLength(1);
    expect(recorder.dialogAlerts).toHaveLength(0);
    expect(loadSettingsFile(settingsPath).showSeconds).toBe(true);
  });

  test("the timestamp command and the dialog share one config", async () => {
    const settingsPath = tempSettings("shared");
    writeFileSync(settingsPath, JSON.stringify({ enabled: true }));
    const recorder = newRecorder();
    plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));

    await runSlash(recorder, "timestamp");
    expect(loadSettingsFile(settingsPath).enabled).toBe(false);

    await runSlash(recorder, "timestamp-settings");
    expect(recorder.dialogOptions[0]?.map((option) => option.title)).toContain("enabled: off");
    expect(recorder.toasts).toContain("Timestamps off");
  });
});

describe("plugin service wiring", () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, FRAME_CALLBACK_KEY);
  });

  test("commands changing the settings reach service subscribers", async () => {
    const settingsPath = tempSettings("service-notify");
    writeFileSync(settingsPath, JSON.stringify({ enabled: true, showSeconds: true }));
    const recorder = newRecorder();
    const cleanup = plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));
    try {
      const api = getApi();
      expect(api).toBeDefined();
      let calls = 0;
      const stop = api!.subscribe(() => {
        calls += 1;
      });

      await runSlash(recorder, "timestamp");
      expect(calls).toBe(1);

      recorder.dialogReplies.push("showSeconds", "done");
      await runSlash(recorder, "timestamp-settings");
      expect(calls).toBe(2);

      stop();
      await runSlash(recorder, "timestamp");
      expect(calls).toBe(2);
    } finally {
      cleanup();
    }
  });

  test("cleanup withdraws the published service", () => {
    const settingsPath = tempSettings("service-cleanup");
    const recorder = newRecorder();
    const cleanup = plugin.setup(fakeContext(fakeRenderer(recorder), recorder, { settingsPath }));

    const api = getApi();
    expect(api).toBeDefined();
    cleanup();

    expect(getApi()).toBeUndefined();
    expect((globalThis as Record<symbol, unknown>)[Symbol.for("message-timestamps.api")]).toBeUndefined();
  });
});

describe("toTimeline assistant text rows", () => {
  test("user messages have no assistant text row", () => {
    expect(toTimeline([{ id: "u1", type: "user", time: { created: 1 } }])).toEqual([
      { id: "u1", role: "user", time: { created: 1 }, textRowID: undefined },
    ]);
  });

  test("text-only assistant messages use the boundary row", () => {
    const [message] = toTimeline([
      { id: "a1", type: "assistant", time: { created: 1 }, content: [{ type: "text", text: "hello" }] },
    ], true);

    expect(message.textRowID).toBe("a1");
  });

  test("assistant text rows are only computed when start stamps are enabled", () => {
    const [message] = toTimeline([
      { id: "a1", type: "assistant", time: { created: 1 }, content: [{ type: "text", text: "hello" }] },
    ]);

    expect(message.textRowID).toBeUndefined();
  });

  test("text after reasoning uses its session-part row", () => {
    const [message] = toTimeline([
      {
        id: "a1",
        type: "assistant",
        time: { created: 1 },
        content: [
          { type: "reasoning", text: "thinking" },
          { type: "text", text: "hello" },
        ],
      },
    ], true);

    expect(message.textRowID).toBe("session-part:a1:text:0");
  });

  test("text after a tool uses its session-part row", () => {
    const [message] = toTimeline([
      {
        id: "a1",
        type: "assistant",
        time: { created: 1 },
        content: [
          { type: "tool", id: "tool-1" },
          { type: "text", text: "hello" },
        ],
      },
    ], true);

    expect(message.textRowID).toBe("session-part:a1:text:0");
  });

  test("empty leading text parts do not shift the rendered row", () => {
    const [message] = toTimeline([
      {
        id: "a1",
        type: "assistant",
        time: { created: 1 },
        content: [
          { type: "text", text: "" },
          { type: "text", text: "hello" },
        ],
      },
    ], true);

    expect(message.textRowID).toBe("a1");
  });

  test("assistant messages without text have no start row", () => {
    const [message] = toTimeline([
      {
        id: "a1",
        type: "assistant",
        time: { created: 1 },
        content: [{ type: "tool", id: "tool-1" }],
      },
    ], true);

    expect(message.textRowID).toBeUndefined();
  });
});
